const mongoose = require('mongoose');

const { ObjectId } = mongoose.Schema.Types;

// agreem360 ERP (D159; docs/ERP.md section 6): goods a customer sent back. The money is the credit
// note made with it against the tax invoice (TaxInvoice kind credit_note, GST taken back); the goods
// come back into a godown (kind sale_return) at the cost they left at, in the same batches and
// pieces — or stay out (damaged, kept by the customer) when restock is off.
const salesReturnSchema = new mongoose.Schema(
  {
    organizationId: { type: ObjectId, ref: 'Organization', required: true },
    number: { type: String, required: true }, // SR/26-27/0001
    financialYear: { type: String, required: true },
    returnDate: { type: Date, required: true },
    invoiceId: { type: ObjectId, ref: 'TaxInvoice', required: true },
    invoiceNumber: { type: String, default: '' },
    creditNoteId: { type: ObjectId, ref: 'TaxInvoice' },
    creditNoteNumber: { type: String, default: '' },
    orderId: { type: ObjectId, ref: 'Order' },
    orderNumber: { type: String, default: '' },
    contactId: { type: ObjectId, ref: 'Contact' },
    customerName: { type: String, default: '' },
    restock: { type: Boolean, default: true },
    godownId: { type: ObjectId, ref: 'Godown' },
    lines: {
      type: [{
        _id: false,
        lineIndex: Number, // the invoice line
        productId: { type: ObjectId, ref: 'Product' },
        name: String,
        unit: String,
        quantity: Number,
        restocked: { type: Number, default: 0 }, // of it, back into stock
        valuePaise: { type: Number, default: 0 }, // at the cost it left at
      }],
      default: [],
    },
    totalPaise: { type: Number, default: 0 }, // the credit note's total
    reason: { type: String, trim: true, maxlength: 300, default: '' },
    stockError: { type: String, default: '' }, // the goods could not go back into stock (the credit note stands)
    createdById: { type: ObjectId, ref: 'User' },
    createdByName: { type: String, default: '' },
  },
  { timestamps: true },
);

salesReturnSchema.index({ organizationId: 1, number: 1 }, { unique: true });
salesReturnSchema.index({ organizationId: 1, returnDate: -1 });
salesReturnSchema.index({ organizationId: 1, orderId: 1 });

module.exports = mongoose.model('SalesReturn', salesReturnSchema);
