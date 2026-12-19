const mongoose = require('mongoose');
const User = require('../models/User');
const Organization = require('../models/Organization');
const OrganizationMember = require('../models/OrganizationMember');
const Session = require('../models/Session');
const env = require('../config/env');
const logger = require('../config/logger');
const httpError = require('../utils/httpError');
const { audit } = require('../utils/audit');
const { signAccessToken } = require('../utils/tokens');
const { verifyGoogleIdToken } = require('../integrations/google/idToken');
const sessionService = require('./sessionService');
const inviteService = require('./inviteService');
const planService = require('./planService');
const loginAlertService = require('./loginAlertService');
const workspaceService = require('./workspaceService');
const { hiddenModulesOf } = require('./teamSettingsService');
const { DEFAULT_CRM_TYPE } = require('../constants/crmTypes');
const { DEFAULT_PREFERENCES } = require('../constants/preferences');

function safeGoogleAuthMessage(error) {
  const message = String(error.message || '');
  if (/token used too early|issued in the future|iat/i.test(message)) {
    return 'Google token rejected because the server clock is not synchronized. Synchronize the server time and try again.';
  }
  if (/expired|exp/i.test(message)) return 'Google token expired. Start Google sign-in again.';
  if (/audience|azp|client/i.test(message)) return 'Google token audience does not match this application. Check the configured Google client ID.';
  if (/issuer|iss/i.test(message)) return 'Google token issuer is not trusted.';
  if (/segment|jwt|token/i.test(message)) return 'Google returned an invalid authentication token.';
  return 'Google authentication failed. Please try again.';
}

const activeMemberships = (userId) => OrganizationMember.find({ userId, status: 'active' }).sort({ createdAt: 1 });

// Users who signed up before memberships existed own the organization on their user record.
async function adoptLegacyOrganization(user) {
  if (!user.organizationId) return false;
  const organization = await Organization.findById(user.organizationId);
  if (!organization) return false;
  const ownedByUser = !organization.ownerId || String(organization.ownerId) === String(user._id);
  const hasAnyMember = await OrganizationMember.exists({ organizationId: organization._id, ...inviteService.INCLUDING_REMOVED });
  if (!ownedByUser || hasAnyMember) return false;
  await OrganizationMember.create({ organizationId: organization._id, userId: user._id, role: 'owner' });
  return true;
}

async function createOrganizationFor(user) {
  await mongoose.connection.transaction(async (session) => {
    // A new organization starts the 30-day trial (D48).
    const [organization] = await Organization.create([{ name: `${user.name || user.email || 'My'} Organization`, ownerId: user._id, ...planService.trialFields() }], { session });
    await OrganizationMember.create([{ organizationId: organization._id, userId: user._id, role: 'owner' }], { session });
  });
}

async function describeMemberships(userId) {
  const memberships = await activeMemberships(userId).populate({ path: 'organizationId', select: 'name logoUrl' });
  return memberships
    .filter((member) => member.organizationId)
    .map((member) => ({ organizationId: member.organizationId._id, organizationName: member.organizationId.name, role: member.role }));
}

// A company typed on the login page (D66) lets in its active members and people it has invited
// (by this email), and an owner from before memberships existed. Nobody else, and no new company.
async function mayEnterWorkspace(user, organization, email) {
  if (user && await OrganizationMember.exists({ organizationId: organization._id, userId: user._id, status: 'active' })) return true;
  if (await inviteService.hasPendingInvite(organization._id, email)) return true;
  return Boolean(user && String(user.organizationId) === String(organization._id) && await adoptLegacyOrganization(user));
}

// The person as the pages keep them (a copy in the browser), with their language and theme.
function preferencesOf(user) {
  return {
    language: user.preferences?.language || DEFAULT_PREFERENCES.language,
    theme: user.preferences?.theme || DEFAULT_PREFERENCES.theme,
  };
}
function userSummary(user) {
  return { id: user.googleId, email: user.email, name: user.name, picture: user.picture, preferences: preferencesOf(user) };
}

function memberSummary(member) {
  return { id: member._id, role: member.role, modules: member.modules, permissions: member.permissions };
}

async function loginWithGoogle(req, { credential, inviteToken, workspace, language }) {
  let payload;
  try {
    payload = await verifyGoogleIdToken(credential);
  } catch (error) {
    const reason = safeGoogleAuthMessage(error);
    logger.warn(`Google login verification failed: ${reason}`);
    throw httpError(401, 'INVALID_GOOGLE_CREDENTIAL', reason);
  }
  if (!payload?.sub || !payload.email) throw httpError(401, 'INVALID_GOOGLE_CREDENTIAL', 'Google did not return an email address.');
  if (payload.email_verified === false) throw httpError(401, 'INVALID_GOOGLE_CREDENTIAL', 'Verify your Google email address first.');
  const email = payload.email.toLowerCase();
  const workspaceOrganization = workspace ? await workspaceService.byCode(workspace) : null;

  let user = await User.findOne({ googleId: payload.sub });
  if (user?.disabledAt) throw httpError(403, 'FORBIDDEN', 'This account is disabled.');
  // Refused before anything is saved: no new account, no invite accepted, no company made.
  if (workspaceOrganization && !(await mayEnterWorkspace(user, workspaceOrganization, email))) {
    throw workspaceService.notInWorkspace(workspaceOrganization);
  }
  const workspaceId = workspaceOrganization?._id || null;
  if (!user) {
    user = await User.create({ googleId: payload.sub, email, name: payload.name || email, picture: payload.picture || '' });
  } else {
    user.email = email;
    user.name = payload.name || user.name;
    user.picture = payload.picture || user.picture;
  }
  // The language picked on the login page becomes theirs, unless they already chose one (CP5).
  if (language && !user.preferences?.language) user.set('preferences.language', language);

  const { invitedOrganizationId, inviteError } = await inviteService.acceptPendingInvites(user, email, inviteToken);
  // Unless this browser is remembered, the mobile number and a WhatsApp code come next (D58):
  // no session yet, only what the login page needs for those steps.
  await user.save();
  const loginService = require('./loginService'); // eslint-disable-line global-require
  const pending = await loginService.secondStepFor(req, user, { invitedOrganizationId, inviteError, workspaceId });
  if (pending) return { refreshToken: null, data: pending };
  const session = await startSession(req, user, { invitedOrganizationId, inviteError, workspaceId, method: 'google' });
  await loginService.linkRememberedBrowser(req, user, session.familyId);
  return session;
}

// After a sign-in (Google, or a WhatsApp code to a verified phone, Phase 10E): picks the
// organization (the company typed on the login page, else an invite's, else the last one used),
// opens a session, and answers like POST /auth/google. With a company typed (workspaceId, D66)
// the person must still be its member and no organization is ever made.
async function startSession(req, user, { invitedOrganizationId = null, inviteError = null, workspaceId = null, method = 'google' } = {}) {
  let memberships = await activeMemberships(user._id);
  if (workspaceId) {
    if (!memberships.some((member) => String(member.organizationId) === String(workspaceId))) {
      throw workspaceService.notInWorkspace((await Organization.findById(workspaceId, { name: 1 })) || { name: 'this company' });
    }
  } else if (!memberships.length) {
    if (!(await adoptLegacyOrganization(user))) await createOrganizationFor(user);
    memberships = await activeMemberships(user._id);
  }

  const memberOf = memberships.map((member) => String(member.organizationId));
  const preferred = [workspaceId, invitedOrganizationId, user.organizationId].filter(Boolean).map(String);
  const organizationId = preferred.find((id) => memberOf.includes(id)) || memberOf[0];
  const member = memberships.find((item) => String(item.organizationId) === organizationId);

  user.organizationId = organizationId;
  user.lastLoginAt = new Date();
  await user.save();

  // A browser this person never logged in from gets them a "New login" alert (D63).
  const browser = await loginAlertService.recognize(req, user);
  const { session, refreshToken } = await sessionService.createSession({
    userId: user._id, organizationId, userAgent: req.get('user-agent'), ip: req.ip, loginMethod: method,
  });
  const token = signAccessToken({ userId: user._id, organizationId, sessionId: session._id });
  req.user = user; // the audit log shows who signed in
  await audit(req, { organizationId, action: 'auth.login', entityType: 'User', entityId: user._id, ...(method !== 'google' && { changes: { method } }) });
  if (!browser.known) {
    const { shortAgent } = require('./loginService'); // eslint-disable-line global-require
    await loginAlertService.alertNewLogin(req, { user, member, device: shortAgent(req.get('user-agent')) });
  }

  return {
    refreshToken,
    browser: browser.cookie, // the cookie that makes this browser known next time (D63)
    familyId: session.familyId, // the browser's entry under "Where you're logged in"
    data: {
      token,
      user: userSummary(user),
      organizationId,
      member: memberSummary(member),
      memberships: await describeMemberships(user._id),
      twoFactor: require('./totpService').summaryOf(user, member), // eslint-disable-line global-require
      ...(inviteError && { inviteError }),
    },
  };
}

// Rotates the refresh token. If the member lost access to the session's organization,
// the session moves to another organization they belong to (or ends).
async function refresh(req, refreshToken) {
  const { session, refreshToken: nextRefreshToken } = await sessionService.rotateSession(refreshToken, {
    userAgent: req.get('user-agent'), ip: req.ip,
  });
  const user = await User.findById(session.userId);
  if (!user || user.disabledAt) {
    await sessionService.revokeFamily(session.familyId, 'logout');
    throw httpError(401, 'USER_NOT_REGISTERED', 'Please sign in again.');
  }

  let member = await OrganizationMember.findOne({ organizationId: session.organizationId, userId: user._id, status: 'active' });
  if (!member) {
    [member] = await activeMemberships(user._id);
    if (!member) {
      await sessionService.revokeFamily(session.familyId, 'removed');
      throw httpError(403, 'NO_MEMBERSHIP', 'You are not a member of any organization. Ask an admin to invite you again.');
    }
    session.organizationId = member.organizationId;
    await session.save();
  }

  const token = signAccessToken({ userId: user._id, organizationId: member.organizationId, sessionId: session._id });
  return { refreshToken: nextRefreshToken, data: { token, organizationId: member.organizationId } };
}

async function logout(refreshToken) {
  await sessionService.revokeByToken(refreshToken, 'logout');
}

async function switchOrganization(req, organizationId) {
  const member = await OrganizationMember.findOne({ organizationId, userId: req.user._id, status: 'active' });
  if (!member) throw httpError(403, 'FORBIDDEN', 'You are not a member of that organization.');
  const session = await Session.findOne({ _id: req.sessionId, userId: req.user._id, revokedAt: null });
  if (!session) throw httpError(401, 'INVALID_AUTHENTICATION', 'Please sign in again.');
  session.organizationId = organizationId;
  await session.save();
  req.user.organizationId = organizationId;
  await req.user.save();

  const token = signAccessToken({ userId: req.user._id, organizationId, sessionId: session._id });
  return { token, organizationId, member: memberSummary(member) };
}

async function me(req) {
  const organization = await Organization.findById(req.tenant.organizationId).select('name logoUrl crmType suite sample settings.hiddenModules settings.privacy.deviceCopies settings.privacy.lastErasureAt');
  return {
    user: userSummary(req.user),
    // hiddenModules (D76): every page leaves them out of the menu at once.
    // D120: whether this phone may keep copies of the Inbox for working offline, and when a
    // customer was last erased (the phone drops the copies it kept before then).
    organization: {
      id: organization?._id, name: organization?.name || '', logoUrl: organization?.logoUrl || '', hiddenModules: hiddenModulesOf(organization),
      deviceCopies: organization?.settings?.privacy?.deviceCopies !== false, copiesClearedAt: organization?.settings?.privacy?.lastErasureAt || null,
      crmType: organization?.crmType || DEFAULT_CRM_TYPE, // every page speaks this kind of business's words
      apps: require('./suiteService').onIds(organization), // eslint-disable-line global-require -- D156: the agreem360 apps it uses (the app switcher)
      sample: await require('./sampleCompanyService').describe(organization), // eslint-disable-line global-require -- D163: an ERP sample company
    },
    member: memberSummary(req.member),
    memberships: await describeMemberships(req.user._id),
    // 2-step login with the app (F7): on or off, and for owners and admins by when it is needed.
    twoFactor: require('./totpService').summaryOf(req.user, req.member), // eslint-disable-line global-require
    // D104: one of the platform's admins (PLATFORM_ADMIN_EMAILS): the menu shows the admin page.
    platformAdmin: env.platformAdminEmails.includes(String(req.user.email || '').toLowerCase()),
  };
}

// GET/PATCH /auth/login-alerts — whether the new-login alert is also emailed (D104).
function loginAlerts(req) {
  return { email: req.user.loginAlertEmails !== false, emailsOn: require('./emailService').enabled() }; // eslint-disable-line global-require
}
async function updateLoginAlerts(req, { email }) {
  req.user.loginAlertEmails = email;
  await req.user.save();
  return loginAlerts(req);
}

// PATCH /auth/preferences — the person's own language and theme (CP5), for every company they
// belong to and every device.
async function updatePreferences(req, changes) {
  for (const key of ['language', 'theme']) {
    if (changes[key]) req.user.set(`preferences.${key}`, changes[key]);
  }
  await req.user.save();
  return preferencesOf(req.user);
}

module.exports = { loginWithGoogle, startSession, refresh, logout, switchOrganization, me, updatePreferences, loginAlerts, updateLoginAlerts };
