const express = require('express');
const healthRoutes = require('./health');
const clientErrorRoutes = require('./clientErrors');
const stagingRoutes = require('./staging');
const siteRoutes = require('./site');
const privacyRoutes = require('./privacy');
const searchRoutes = require('./search');
const authRoutes = require('./auth');
const organizationRoutes = require('./organization');
const memberRoutes = require('./members');
const inviteRoutes = require('./invites');
const gmailRoutes = require('./gmail');
const { microsoftRoutes, teamsRoutes } = require('./microsoft');
const contactRoutes = require('./contacts');
const customFieldRoutes = require('./customFields');
const approvalRuleRoutes = require('./approvalRules');
const { objectRoutes: customObjectRoutes, lookupRoutes } = require('./customObjects');
const recordRoutes = require('./records');
const productRoutes = require('./products');
const leadRoutes = require('./leads');
const pipelineRoutes = require('./pipelines');
const boardRoutes = require('./boards');
const smsRoutes = require('./sms');
const { dialerRoutes, bulkRoutes } = require('./outbound');
const googleRoutes = require('./google');
const { projectRoutes, templateRoutes: projectTemplateRoutes } = require('./projects');
const { callRoutes, telephonyRoutes } = require('./calls');
const quotationRoutes = require('./quotations');
const orderRoutes = require('./orders');
const invoiceRoutes = require('./invoices');
const receiptRoutes = require('./receipts');
const importRoutes = require('./imports');
const exportRoutes = require('./exports');
const whatsappRoutes = require('./whatsapp');
const devRoutes = require('./dev');
const conversationRoutes = require('./conversations');
const scheduledMessageRoutes = require('./scheduledMessages');
const quickReplyRoutes = require('./quickReplies');
const templateRoutes = require('./templates');
const leadSourceRoutes = require('./leadSources');
const { assignmentRoutes, autoReplyRoutes } = require('./routing');
const { taskRoutes, eventRoutes } = require('./workItems');
const ticketRoutes = require('./tickets');
const documentRoutes = require('./documents');
const campaignRoutes = require('./campaigns');
const { workflowRoutes, runRoutes, sequenceRoutes, enrollmentRoutes, notificationRoutes } = require('./automation');
const { faqRuleRoutes, botRoutes } = require('./bot');
const segmentRoutes = require('./segments');
const broadcastRoutes = require('./broadcasts');
const { settingsRoutes: paymentRoutes, linkRoutes: paymentLinkRoutes } = require('./payments');
const reportRoutes = require('./reports');
const billingRoutes = require('./billing');
const aiRoutes = require('./ai');
const pushRoutes = require('./push');
const auditLogRoutes = require('./auditLogs');
const { apiKeyRoutes, webhookRoutes: outboundWebhookRoutes, metaConversionsRoutes, statusRoutes: integrationStatusRoutes } = require('./integrations');

const router = express.Router();

router.use('/health', healthRoutes);
router.use('/client-errors', clientErrorRoutes); // F3: errors in the pages
router.use('/staging', stagingRoutes); // F2: staging only
router.use('/site', siteRoutes);
router.use('/privacy', privacyRoutes);
router.use('/search', searchRoutes);
router.use('/auth', authRoutes);
router.use('/organization', organizationRoutes);
router.use('/members', memberRoutes);
router.use('/invites', inviteRoutes);
router.use('/gmail', gmailRoutes);
router.use('/contacts', contactRoutes);
router.use('/custom-fields', customFieldRoutes);
router.use('/approval-rules', approvalRuleRoutes); // D77
router.use('/custom-objects', customObjectRoutes);
router.use('/records', recordRoutes);
router.use('/lookup', lookupRoutes);
router.use('/products', productRoutes);
router.use('/leads', leadRoutes);
router.use('/pipelines', pipelineRoutes); // D84
router.use('/boards', boardRoutes); // D87
router.use('/sms', smsRoutes); // D88
router.use('/dialer', dialerRoutes); // D89
router.use('/bulk', bulkRoutes); // D89
router.use('/google', googleRoutes); // D90
router.use('/projects', projectRoutes); // D92
router.use('/project-templates', projectTemplateRoutes); // D92
router.use('/calls', callRoutes); // D85
router.use('/telephony', telephonyRoutes); // D85
router.use('/quotations', quotationRoutes);
router.use('/pricing', quotationRoutes.pricingRouter);
router.use('/orders', orderRoutes);
router.use('/invoices', invoiceRoutes); // D101
router.use('/receipts', receiptRoutes); // D101
router.use('/imports', importRoutes);
router.use('/exports', exportRoutes);
router.use('/whatsapp', whatsappRoutes);
router.use('/dev', devRoutes);
router.use('/conversations', conversationRoutes);
router.use('/scheduled-messages', scheduledMessageRoutes); // D103
router.use('/platform', require('./platform')); // D104: the platform admin page
router.use('/status', require('./status')); // D151: is the CRM working? (public)
router.use('/suite', require('./suite')); // D156: the agreem360 apps of this company
router.use('/erp', require('./erp')); // D156: agreem360 ERP (Phase 1 of the suite plan)
router.use('/delivery-problems', require('./deliveryProblems')); // D151: Settings → Failed sends
router.use('/help', require('./help')); // D118: help inside the CRM
router.use('/quick-replies', quickReplyRoutes);
router.use('/templates', templateRoutes);
router.use('/lead-sources', leadSourceRoutes);
router.use('/assignment-rules', assignmentRoutes);
router.use('/auto-reply-rules', autoReplyRoutes);
router.use('/tasks', taskRoutes);
router.use('/events', eventRoutes);
router.use('/tickets', ticketRoutes);
router.use('/ticket-sla', require('./ticketSla')); // D107: the ticket SLA's limits
router.use('/sheet-syncs', require('./sheetSync')); // D108: new leads and orders into Google Sheets
router.use('/tally', require('./tally')); // D109: invoices, credit notes and receipts for Tally
router.use('/whatsapp-forms', require('./whatsappForms')); // D110: forms inside WhatsApp (Flows)
router.use('/whatsapp-calls', require('./whatsappCalls')); // D111: WhatsApp calls in the Inbox
router.use('/social', require('./social')); // D112: Instagram and Messenger accounts
router.use('/documents', documentRoutes);
router.use('/campaigns', campaignRoutes);
router.use('/workflows', workflowRoutes);
router.use('/automation-runs', runRoutes);
router.use('/sequences', sequenceRoutes);
router.use('/sequence-enrollments', enrollmentRoutes);
router.use('/notifications', notificationRoutes);
router.use('/faq-rules', faqRuleRoutes);
router.use('/bot', botRoutes);
router.use('/segments', segmentRoutes);
router.use('/broadcasts', broadcastRoutes);
router.use('/payments', paymentRoutes);
router.use('/payment-links', paymentLinkRoutes);
router.use('/reports', reportRoutes);
router.use('/billing', billingRoutes);
router.use('/ai', aiRoutes);
router.use('/push', pushRoutes);
router.use('/audit-logs', auditLogRoutes);
router.use('/api-keys', apiKeyRoutes);
router.use('/outbound-webhooks', outboundWebhookRoutes);
router.use('/meta-conversions', metaConversionsRoutes);
// Microsoft 365 and Teams (D83), before /integrations (whose router is for owners and admins only).
router.use('/integrations/microsoft', microsoftRoutes);
router.use('/integrations/teams-channels', teamsRoutes);
router.use('/integrations', integrationStatusRoutes); // D78

module.exports = router;
