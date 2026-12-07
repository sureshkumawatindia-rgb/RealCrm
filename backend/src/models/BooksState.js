const mongoose = require('mongoose');

// agreem360 ERP → Accounts (D160): how far a company's books have caught up with its documents — the
// moment the last catch-up began (documents changed since then are posted again on the next one).
const booksStateSchema = new mongoose.Schema(
  {
    organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, unique: true },
    syncedFrom: { type: Date }, // documents changed at or after this are looked at again
    lastSyncAt: { type: Date },
  },
  { timestamps: true },
);

module.exports = mongoose.model('BooksState', booksStateSchema);
