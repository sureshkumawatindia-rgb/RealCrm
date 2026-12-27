const crypto = require('crypto');
const os = require('os');
const mongoose = require('mongoose');

// Each test file gets its own database on the shared in-memory replica set. Building every model's
// indexes there takes a while when several files start at once on a slower machine, so this setup
// (and its clean-up) gets two minutes; each test has jest.config's testTimeout.
const SETUP_MS = 2 * 60 * 1000;

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI, {
    dbName: `test_${crypto.randomUUID().slice(0, 8)}`,
    // The driver (7.8 and later) loads os with import(), which Jest's sandbox refuses; it would then
    // greet MongoDB without its name and be turned away. Only here: the server loads it itself.
    runtimeAdapters: { os },
  });
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
}, SETUP_MS);

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}, SETUP_MS);
