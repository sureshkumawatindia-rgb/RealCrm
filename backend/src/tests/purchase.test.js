jest.mock('../integrations/google/idToken', () => require('./helpers/fakeGoogle'));

const GoodsReceipt = require('../models/GoodsReceipt');
const Organization = require('../models/Organization');
const OrganizationMember = require('../models/OrganizationMember');
const Product = require('../models/Product');
const StockMove = require('../models/StockMove');
const User = require('../models/User');
const { financialYear } = require('../utils/money');
const { indiaDate } = require('../utils/dates');
const { api, bearer, login, inviteAndJoin } = require('./helpers/api');

// agreem360 ERP → Purchase (Phase 1C of docs/SUITE_10_PHASES_PLAN.md; D158, docs/ERP.md section 5):
// suppliers (also from a CRM contact), purchase orders with the GST the supplier will charge, sent
// as a PDF link; goods received in parts into a godown at the order's rate; bills (from goods
// receipts, or bringing the goods themselves; input tax; reverse charge), debit notes that send
// goods back, payments settling bills (chosen first, then the oldest; the rest an advance for the
// next bill), the supplier's ledger, payables by age, the purchase register, and who may do what.
const FY = financialYear().slice(2);
const today = indiaDate(0);

describe('ERP purchase', () => {
  let owner;
  let organizationId;
  const get = (url, who = owner) => api().get(`/api/v1${url}`).set(bearer(who.token));
  const post = (url, body = {}, who = owner) => api().post(`/api/v1${url}`).set(bearer(who.token)).send(body);
  const patch = (url, body, who = owner) => api().patch(`/api/v1${url}`).set(bearer(who.token)).send(body);
  const stockOf = async (id) => (await get(`/erp/stock/${id}`)).body.data.product;
  const supplierOf = async (id) => (await get(`/erp/suppliers/${id}`)).body.data.supplier;
  const billOf = async (id) => (await get(`/erp/purchase-bills/${id}`)).body.data;
  let rod;
  let bolt;
  let local;
  let delhi;
  let order;
  let firstReceipt;
  let secondReceipt;
  let steelBill;
  let boltBill;

  beforeAll(async () => {
    owner = await login('purchase-owner@example.com');
    organizationId = owner.data.organizationId;
    await Organization.updateOne({ _id: organizationId }, { $set: { 'suite.early': ['erp'], gstin: '08AAACR5055K1Z7', name: 'Agree Steel Works' } });
    expect((await post('/suite/erp/on')).status).toBe(200);
    rod = (await post('/products', { name: 'Steel rod 12mm', unit: 'kg', pricePaise: 8000, gstRatePct: 18, hsnSac: '7214' })).body.data;
    bolt = (await post('/products', { name: 'Hex bolt M8', unit: 'pcs', pricePaise: 500, gstRatePct: 18 })).body.data;
    await patch(`/erp/stock/${rod.id}`, { purchasePricePaise: 6000 });
    await patch(`/erp/stock/${bolt.id}`, { purchasePricePaise: 200, units: [{ name: 'box', factor: 100 }] });
  });

  it('keeps suppliers: the GSTIN gives the state, numbers as +91…, one supplier per GSTIN or name', async () => {
    const res = await post('/erp/suppliers', { name: 'Shree Steel Traders', gstin: '08abcde1234f1z5', phone: '98765 43210', creditDays: 30, city: 'Jaipur' });
    expect(res.status).toBe(201);
    local = res.body.data;
    expect(local).toMatchObject({ gstin: '08ABCDE1234F1Z5', stateCode: '08', state: 'Rajasthan', phone: '+919876543210', creditDays: 30, balancePaise: 0, active: true });
    expect((await post('/erp/suppliers', { name: 'Another name', gstin: '08ABCDE1234F1Z5' })).body.code).toBe('SUPPLIER_EXISTS');
    expect((await post('/erp/suppliers', { name: 'shree steel traders' })).body.code).toBe('SUPPLIER_EXISTS');
    expect((await post('/erp/suppliers', { name: 'Bad number', phone: '12345' })).body.code).toBe('PHONE_INVALID');
    expect((await post('/erp/suppliers', { name: 'Bad GSTIN', gstin: '08ABC' })).status).toBe(400);
    delhi = (await post('/erp/suppliers', { name: 'Delhi Fasteners', gstin: '07ABCDE1234F1Z5', contactPerson: 'Rakesh' })).body.data;
    expect(delhi).toMatchObject({ stateCode: '07', state: 'Delhi' });
    const found = (await get('/erp/suppliers?q=jaipur')).body.data;
    expect(found.items.map((s) => s.name)).toEqual(['Shree Steel Traders']);
  });

  it('makes a supplier from a CRM contact (a contact can be a customer and a supplier), once', async () => {
    const contact = (await post('/contacts', { name: 'Meena Gupta', company: 'Gupta Packaging', phone: '9811122233', gstin: '08AAAPG1234C1Z2', city: 'Ajmer' })).body.data;
    const res = await post('/erp/suppliers', { contactId: contact.id });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ name: 'Gupta Packaging', contactPerson: 'Meena Gupta', phone: '+919811122233', gstin: '08AAAPG1234C1Z2', city: 'Ajmer', contactId: contact.id });
    expect((await post('/erp/suppliers', { contactId: contact.id, name: 'Gupta Two' })).body.code).toBe('CONTACT_IS_SUPPLIER');
  });

  it('gives the purchase forms the godowns, the company\'s state and the products to buy (searched, scanned or by id)', async () => {
    const ctx = (await get('/erp/purchase/context')).body.data;
    expect(ctx.company).toMatchObject({ stateCode: '08', state: 'Rajasthan', gstin: '08AAACR5055K1Z7' });
    expect(ctx.godowns.map((g) => [g.name, g.isDefault])).toEqual([['Main godown', true]]);
    expect(ctx.roundOff).toBe(true);
    const found = (await get('/erp/purchase/products?q=bolt')).body.data;
    expect(found).toEqual([expect.objectContaining({ name: 'Hex bolt M8', unit: 'pcs', units: [{ name: 'box', factor: 100 }], gstRatePct: 18, purchasePricePaise: 200 })]);
    await patch(`/erp/stock/${bolt.id}`, { barcode: 'BOLT-M8' });
    expect((await get('/erp/purchase/products?code=BOLT-M8')).body.data.map((p) => p.name)).toEqual(['Hex bolt M8']);
    expect((await get('/erp/purchase/products?code=BOLT')).body.data).toEqual([]);
    const byIds = (await get(`/erp/purchase/products?ids=${rod.id},${bolt.id}`)).body.data;
    expect(byIds.map((p) => p.name).sort()).toEqual(['Hex bolt M8', 'Steel rod 12mm']);
  });

  it('a purchase order prices lines from the usual buying rate, with CGST + SGST in the same state', async () => {
    const res = await post('/erp/purchase-orders', {
      supplierId: local.id, expectedDate: indiaDate(7), items: [{ productId: rod.id, quantity: 100, discountType: 'percent', discountValue: 10 }], terms: 'Delivery at our godown.',
    });
    expect(res.status).toBe(201);
    order = res.body.data;
    expect(order.number).toBe(`PO/${FY}/0001`);
    expect(order.status).toBe('open');
    expect(order.interState).toBe(false);
    expect(order.items[0]).toMatchObject({ name: 'Steel rod 12mm', hsnSac: '7214', unit: 'kg', unitPricePaise: 6000, taxablePaise: 540000, cgstPaise: 48600, sgstPaise: 48600, leftQty: 100 });
    expect(order.totals).toMatchObject({ taxablePaise: 540000, taxPaise: 97200, grandTotalPaise: 637200 });
    // Another state: IGST. The terms of the last order come with the next.
    const igst = (await post('/erp/purchase-orders', { supplierId: delhi.id, items: [{ productId: bolt.id, quantity: 2, unit: 'box' }] })).body.data;
    expect(igst).toMatchObject({ number: `PO/${FY}/0002`, interState: true, terms: 'Delivery at our godown.' });
    expect(igst.items[0]).toMatchObject({ unit: 'box', unitPricePaise: 20000, taxablePaise: 40000, igstPaise: 7200, cgstPaise: 0 });
    expect((await post('/erp/purchase-orders', { supplierId: local.id, expectedDate: indiaDate(-3), items: [{ productId: rod.id, quantity: 1 }] })).body.code).toBe('EXPECTED_BEFORE_ORDER');
  });

  it('sends the order as a PDF link on WhatsApp; the link opens the PDF without signing in', async () => {
    const res = await post(`/erp/purchase-orders/${order.id}/send`, { lang: 'en' });
    expect(res.status).toBe(200);
    const { link, whatsappUrl, text } = res.body.data;
    expect(res.body.data.order.status).toBe('sent');
    expect(link).toMatch(/^http:\/\/127\.0\.0\.1:3000\/po\/[a-f0-9]{24}\.[\w-]+$/);
    expect(whatsappUrl.startsWith('https://wa.me/919876543210?text=')).toBe(true);
    expect(text).toContain(`PO/${FY}/0001`);
    expect(text).toContain('₹6,372.00');
    const hindi = await post(`/erp/purchase-orders/${order.id}/send`, { lang: 'hi' });
    expect(hindi.body.data.text).toContain('परचेज़ ऑर्डर');
    const pdf = await api().get(new URL(link).pathname).buffer(true).parse((r, done) => {
      const chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => done(null, Buffer.concat(chunks)));
    });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.body.subarray(0, 4).toString()).toBe('%PDF');
    expect((await api().get(`${new URL(link).pathname}x`)).status).toBe(404);
    expect((await get(`/erp/purchase-orders/${order.id}/pdf`)).headers['content-type']).toBe('application/pdf');
  });

  it('goods come in parts at the order\'s rate (after its discount); never more than ordered', async () => {
    const line = order.items[0];
    const first = await post('/erp/goods-receipts', { purchaseOrderId: order.id, supplierChallan: 'DC-77', items: [{ poLineId: line.id, quantity: 40 }] });
    expect(first.status).toBe(201);
    firstReceipt = first.body.data;
    expect(firstReceipt).toMatchObject({ number: `GRN/${FY}/0001`, purchaseOrderNumber: order.number, valuePaise: 216000, status: 'received' });
    expect(await stockOf(rod.id)).toMatchObject({ quantity: 40, valuePaise: 216000, avgCostPaise: 5400, purchasePricePaise: 5400 });
    const after = (await get(`/erp/purchase-orders/${order.id}`)).body.data;
    expect(after).toMatchObject({ status: 'partly_received', receivedPct: 40 });
    expect(after.items[0]).toMatchObject({ receivedQty: 40, leftQty: 60 });
    expect(after.receipts.map((r) => r.number)).toEqual([firstReceipt.number]);
    const tooMany = await post('/erp/goods-receipts', { purchaseOrderId: order.id, items: [{ poLineId: line.id, quantity: 70 }] });
    expect(tooMany.status).toBe(422);
    expect(tooMany.body.code).toBe('MORE_THAN_ORDERED');
    expect(Number(tooMany.body.errors[0].message)).toBe(60);
    expect((await patch(`/erp/purchase-orders/${order.id}`, { notes: 'x', items: [{ productId: rod.id, quantity: 5 }] })).body.code).toBe('ORDER_LOCKED');
    secondReceipt = (await post('/erp/goods-receipts', { purchaseOrderId: order.id, items: [{ poLineId: line.id, quantity: 60 }] })).body.data;
    expect((await get(`/erp/purchase-orders/${order.id}`)).body.data.status).toBe('received');
    expect(await stockOf(rod.id)).toMatchObject({ quantity: 100, valuePaise: 540000 });
    const moves = (await get(`/erp/stock/moves?productId=${rod.id}`)).body.data.items;
    expect(moves[0]).toMatchObject({ kind: 'receipt', quantity: 60, ref: { kind: 'purchase', number: secondReceipt.number } });
    expect((await post(`/erp/stock/moves/${moves[0].id}/undo`)).body.code).toBe('NOT_MANUAL');
    expect((await post('/erp/goods-receipts', { purchaseOrderId: order.id, items: [{ poLineId: line.id, quantity: 1 }] })).body.code).toBe('ORDER_NOT_OPEN');
  });

  it('a bill covers its goods receipts once, as the supplier wrote it; the same bill number twice is refused', async () => {
    const res = await post('/erp/purchase-bills', {
      supplierId: local.id, supplierInvoiceNo: 'SS/1001', billDate: today, goodsReceiptIds: [firstReceipt.id, secondReceipt.id],
      items: [{ productId: rod.id, quantity: 100, unitPricePaise: 5400 }],
    });
    expect(res.status).toBe(201);
    steelBill = res.body.data;
    expect(steelBill).toMatchObject({ number: `PB/${FY}/0001`, kind: 'bill', status: 'unpaid', payablePaise: 637200, duePaise: 637200, itcEligible: true, purchaseOrderId: order.id });
    expect(steelBill.totals).toMatchObject({ taxablePaise: 540000, cgstPaise: 48600, sgstPaise: 48600, grandTotalPaise: 637200 });
    expect(Math.round((new Date(steelBill.dueDate) - new Date(steelBill.billDate)) / 86400000)).toBe(30); // the supplier's credit days
    expect(steelBill.warnings).toEqual([]);
    expect((await GoodsReceipt.findById(firstReceipt.id)).billId.toString()).toBe(steelBill.id);
    const again = await post('/erp/purchase-bills', { supplierId: local.id, supplierInvoiceNo: 'ss/1001', billDate: today, items: [{ name: 'x', quantity: 1, unitPricePaise: 100 }] });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('DUPLICATE_BILL');
    expect((await post(`/erp/goods-receipts/${firstReceipt.id}/cancel`)).body.code).toBe('RECEIPT_BILLED');
    expect((await post('/erp/purchase-bills', { supplierId: local.id, supplierInvoiceNo: 'SS/1009', billDate: today, goodsReceiptIds: [firstReceipt.id], items: [{ productId: rod.id, quantity: 1 }] })).body.code).toBe('RECEIPT_BILLED');
    expect((await post('/erp/purchase-bills', { supplierId: local.id, supplierInvoiceNo: 'SS/1010', billDate: indiaDate(1), items: [{ productId: rod.id, quantity: 1 }] })).body.code).toBe('DATE_IN_FUTURE');
    expect((await supplierOf(local.id))).toMatchObject({ duePaise: 637200, balancePaise: 637200, creditPaise: 0 });
  });

  it('a bill can bring its goods in itself (IGST from another state; freight is not stock)', async () => {
    const res = await post('/erp/purchase-bills', {
      supplierId: delhi.id, supplierInvoiceNo: 'DF-55', billDate: today, receiveGoods: true,
      items: [{ productId: bolt.id, unit: 'box', quantity: 5, unitPricePaise: 18000 }, { name: 'Freight', hsnSac: '9965', quantity: 1, unitPricePaise: 50000, gstRatePct: 18 }],
    });
    expect(res.status).toBe(201);
    boltBill = res.body.data;
    expect(boltBill).toMatchObject({ interState: true, payablePaise: 165200 });
    expect(boltBill.totals).toMatchObject({ taxablePaise: 140000, igstPaise: 25200, cgstPaise: 0 });
    expect(boltBill.goodsReceiptIds).toHaveLength(1);
    const receipt = (await get(`/erp/goods-receipts/${boltBill.goodsReceiptIds[0]}`)).body.data;
    expect(receipt).toMatchObject({ madeByBill: true, supplierChallan: 'DF-55', valuePaise: 90000, bill: { number: boltBill.number } });
    expect(await stockOf(bolt.id)).toMatchObject({ quantity: 500, valuePaise: 90000, avgCostPaise: 180, purchasePricePaise: 180 });
    expect((await post(`/erp/goods-receipts/${receipt.id}/cancel`)).body.code).toBe('RECEIPT_BILLED');
  });

  it('a debit note sends goods back against its bill (stock out at the note\'s rate), never more than the bill', async () => {
    const res = await post('/erp/debit-notes', { supplierId: delhi.id, billId: boltBill.id, reason: 'Wrong size', returnsGoods: true, items: [{ productId: bolt.id, unit: 'box', quantity: 1, unitPricePaise: 18000 }] });
    expect(res.status).toBe(201);
    const note = res.body.data;
    expect(note).toMatchObject({ number: `DN/${FY}/0001`, kind: 'debit_note', billNumber: boltBill.number, payablePaise: 21200, returnsGoods: true, status: 'paid' }); // ₹212.40, rounded to the rupee
    expect(await stockOf(bolt.id)).toMatchObject({ quantity: 400, valuePaise: 72000 });
    const move = await StockMove.findOne({ 'ref.id': note.id, kind: 'purchase_return' }).lean();
    expect(move).toMatchObject({ quantity: -100, unitCostPaise: 180, entered: { quantity: 1, unit: 'box' } });
    expect(await billOf(boltBill.id)).toMatchObject({ debitedPaise: 21200, duePaise: 144000, status: 'partly_paid' });
    const tooBig = await post('/erp/debit-notes', { supplierId: delhi.id, billId: boltBill.id, items: [{ name: 'Rate difference', quantity: 1, unitPricePaise: 200000, gstRatePct: 18 }] });
    expect(tooBig.body.code).toBe('NOTE_MORE_THAN_BILL');
    expect((await post(`/erp/purchase-bills/${boltBill.id}/cancel`)).body.code).toBe('BILL_HAS_NOTES');
    // Cancelling the note brings the goods back; then the bill can go, and its goods with it.
    expect((await post(`/erp/debit-notes/${note.id}/cancel`, { reason: 'Kept them' })).body.data.status).toBe('cancelled');
    expect((await stockOf(bolt.id)).quantity).toBe(500);
    const cancelled = await post(`/erp/purchase-bills/${boltBill.id}/cancel`, { reason: 'Entered twice' });
    expect(cancelled.body.data).toMatchObject({ status: 'cancelled', cancelReason: 'Entered twice', duePaise: 0 });
    expect(await stockOf(bolt.id)).toMatchObject({ quantity: 0, valuePaise: 0 });
    expect((await GoodsReceipt.findById(boltBill.goodsReceiptIds[0])).status).toBe('cancelled');
    expect(await supplierOf(delhi.id)).toMatchObject({ duePaise: 0, balancePaise: 0 });
  });

  it('payments settle the bills chosen first, then the oldest; the rest is an advance for the next bill', async () => {
    const first = await post('/erp/supplier-payments', { supplierId: local.id, amountPaise: 300000, mode: 'upi', reference: 'UTR123', billIds: [steelBill.id] });
    expect(first.status).toBe(201);
    expect(first.body.data).toMatchObject({ number: `PAY/${FY}/0001`, advancePaise: 0, allocations: [{ billId: steelBill.id, billNumber: steelBill.number, amountPaise: 300000 }] });
    expect(await billOf(steelBill.id)).toMatchObject({ paidPaise: 300000, duePaise: 337200, status: 'partly_paid' });
    const second = (await post('/erp/supplier-payments', { supplierId: local.id, amountPaise: 400000, mode: 'bank' })).body.data;
    expect(second).toMatchObject({ advancePaise: 62800, allocations: [{ billNumber: steelBill.number, amountPaise: 337200 }] });
    expect(await billOf(steelBill.id)).toMatchObject({ status: 'paid', duePaise: 0 });
    expect(await supplierOf(local.id)).toMatchObject({ duePaise: 0, creditPaise: 62800, balancePaise: -62800 });
    // The next bill takes the advance.
    const next = (await post('/erp/purchase-bills', { supplierId: local.id, supplierInvoiceNo: 'SS/1002', billDate: today, items: [{ name: 'Cutting charges', hsnSac: '9988', quantity: 1, unitPricePaise: 50000, gstRatePct: 18 }] })).body.data;
    expect(next).toMatchObject({ payablePaise: 59000, paidPaise: 59000, status: 'paid' });
    expect(await supplierOf(local.id)).toMatchObject({ creditPaise: 3800, balancePaise: -3800 });
    const paid = (await get(`/erp/purchase-bills/${steelBill.id}`)).body.data.payments;
    expect(paid.map((p) => p.amountPaise)).toEqual([300000, 337200]);
    // Cancelling a payment: what it settled is owed again.
    expect((await post(`/erp/supplier-payments/${second.id}/cancel`, { reason: 'Bounced' })).body.data.status).toBe('cancelled');
    expect(await billOf(steelBill.id)).toMatchObject({ paidPaise: 300000, duePaise: 337200, status: 'partly_paid' });
    expect(await billOf(next.id)).toMatchObject({ paidPaise: 0, status: 'unpaid' });
    expect(await supplierOf(local.id)).toMatchObject({ duePaise: 396200, creditPaise: 0, balancePaise: 396200 });
    const ledger = (await get(`/erp/suppliers/${local.id}/ledger`)).body.data;
    expect(ledger.entries.map((e) => [e.kind, e.owedPaise, e.settledPaise, e.balancePaise])).toEqual([
      ['bill', 637200, 0, 637200], ['payment', 0, 300000, 337200], ['bill', 59000, 0, 396200],
    ]);
    expect(ledger.closingPaise).toBe(396200);
  });

  it('an opening balance is owed first; a late bill shows in the payables by age and on the ERP home', async () => {
    const old = (await post('/erp/suppliers', { name: 'Old Traders', openingBalancePaise: 100000 })).body.data;
    expect(old).toMatchObject({ duePaise: 100000, openingDuePaise: 100000, balancePaise: 100000 });
    const pay = (await post('/erp/supplier-payments', { supplierId: old.id, amountPaise: 50000, mode: 'cash' })).body.data;
    expect(pay.allocations).toEqual([{ billId: null, billNumber: '', opening: true, amountPaise: 50000 }]);
    const late = await post('/erp/purchase-bills', { supplierId: old.id, supplierInvoiceNo: 'OT-9', billDate: indiaDate(-40), items: [{ name: 'Packing material', quantity: 10, unitPricePaise: 10000, gstRatePct: 12 }] });
    expect(late.body.data).toMatchObject({ payablePaise: 112000 });
    const payables = (await get('/erp/payables')).body.data;
    expect(payables.buckets['31-60']).toMatchObject({ count: 1, duePaise: 112000 });
    expect(payables.duePaise).toBe(396200 + 50000 + 112000);
    expect(payables.overdue[0]).toMatchObject({ number: late.body.data.number, daysLate: 40 });
    expect(payables.suppliers[0]).toMatchObject({ name: 'Shree Steel Traders', duePaise: 396200 });
    const home = (await get('/erp/summary')).body.data;
    expect(home.payables).toMatchObject({ duePaise: payables.duePaise, overduePaise: payables.overduePaise });
    expect((await get('/erp/purchase-bills?status=overdue')).body.data.items.map((b) => b.supplierInvoiceNo)).toEqual(['OT-9']);
    expect((await get('/erp/suppliers?status=due')).body.data.items[0].name).toBe('Shree Steel Traders');
  });

  it('reverse charge: the supplier is owed the value before GST; the tax is still the company\'s input tax', async () => {
    const transport = (await post('/erp/suppliers', { name: 'Local Transport' })).body.data;
    const res = await post('/erp/purchase-bills', { supplierId: transport.id, supplierInvoiceNo: 'LR-1', billDate: today, reverseCharge: true, items: [{ name: 'Freight', quantity: 1, unitPricePaise: 10000, gstRatePct: 5 }] });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ reverseCharge: true, payablePaise: 10000 });
    expect(res.body.data.totals).toMatchObject({ taxablePaise: 10000, cgstPaise: 250, sgstPaise: 250 });
    expect(res.body.data.warnings.map((w) => w.code)).toContain('SUPPLIER_STATE_ASSUMED');
    const list = (await get(`/erp/purchase-bills?supplierId=${transport.id}`)).body.data;
    expect(list.summary).toMatchObject({ payablePaise: 10000, itcPaise: 500 });
  });

  it('a goods receipt is undone while its goods are in stock, not once they have gone out', async () => {
    const washer = (await post('/products', { name: 'Washer M8', unit: 'pcs', pricePaise: 100, gstRatePct: 18 })).body.data;
    const receipt = (await post('/erp/goods-receipts', { supplierId: local.id, items: [{ productId: washer.id, quantity: 10, unitPricePaise: 50 }] })).body.data;
    expect(await stockOf(washer.id)).toMatchObject({ quantity: 10, valuePaise: 500 });
    await post('/erp/stock/adjust', { direction: 'out', reason: 'own_use', productId: washer.id, quantity: 5 });
    const refused = await post(`/erp/goods-receipts/${receipt.id}/cancel`);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('STOCK_GONE');
    await post('/erp/stock/adjust', { direction: 'in', reason: 'found', productId: washer.id, quantity: 5, unitCostPaise: 50 });
    expect((await post(`/erp/goods-receipts/${receipt.id}/cancel`, { reason: 'Wrong supplier' })).body.data.status).toBe('cancelled');
    expect((await stockOf(washer.id)).quantity).toBe(0);
  });

  it('closes an order part-received (the rest will not come) and cancels one nothing came against', async () => {
    const open = (await post('/erp/purchase-orders', { supplierId: local.id, items: [{ productId: rod.id, quantity: 10 }, { productId: bolt.id, quantity: 100 }] })).body.data;
    await post('/erp/goods-receipts', { purchaseOrderId: open.id, items: [{ poLineId: open.items[0].id, quantity: 10 }] });
    expect((await post(`/erp/purchase-orders/${open.id}/cancel`, { reason: 'Bolts not available' })).body.data.status).toBe('closed');
    const unused = (await post('/erp/purchase-orders', { supplierId: local.id, items: [{ productId: rod.id, quantity: 1 }] })).body.data;
    expect((await post(`/erp/purchase-orders/${unused.id}/cancel`)).body.data.status).toBe('cancelled');
    expect((await post(`/erp/purchase-orders/${unused.id}/send`)).body.code).toBe('ORDER_CANCELLED');
    expect((await get('/erp/purchase-orders?status=pending')).body.data.items.map((o) => o.number)).toEqual([`PO/${FY}/0002`]);
  });

  it('gives the purchase register with GST for the CA (debit notes take away)', async () => {
    const res = await get(`/erp/purchase-bills.csv?from=${indiaDate(-60)}&to=${today}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    const rows = res.text.replace(/^﻿/, '').trim().split('\r\n');
    expect(rows[0]).toContain('Supplier GSTIN');
    expect(rows.find((r) => r.includes('SS/1001'))).toContain('08ABCDE1234F1Z5');
    expect(rows.find((r) => r.includes('SS/1001'))).toContain('5400.00');
    expect(rows.some((r) => r.includes('DF-55'))).toBe(false); // cancelled
  });

  it('needs the Purchase module; cancelling needs the right to delete; suppliers\' numbers are not hidden; another company sees none', async () => {
    const agent = await inviteAndJoin(owner.token, 'purchase-agent@example.com');
    expect((await get('/erp/suppliers', agent)).status).toBe(403);
    const user = await User.findOne({ email: 'purchase-agent@example.com' });
    await OrganizationMember.updateOne({ userId: user._id, organizationId }, { $set: { modules: ['purchase'] } });
    const seen = (await get(`/erp/suppliers/${local.id}`, agent)).body.data.supplier;
    expect(seen.phone).toBe('+919876543210'); // the company's supplier, not a customer
    const pay = await post('/erp/supplier-payments', { supplierId: local.id, amountPaise: 100 }, agent);
    expect(pay.status).toBe(201);
    expect((await post(`/erp/supplier-payments/${pay.body.data.id}/cancel`, {}, agent)).status).toBe(403);
    expect((await get('/erp/stock', agent)).status).toBe(403); // stock is its own module

    const other = await login('purchase-other@example.com');
    await Organization.updateOne({ _id: other.data.organizationId }, { $set: { 'suite.early': ['erp'] } });
    await post('/suite/erp/on', {}, other);
    expect((await get('/erp/suppliers', other)).body.data.items).toEqual([]);
    expect((await get(`/erp/suppliers/${local.id}`, other)).status).toBe(404);
    expect((await get(`/erp/purchase-bills/${steelBill.id}`, other)).status).toBe(404);
    expect((await post('/erp/purchase-orders', { supplierId: local.id, items: [{ productId: rod.id, quantity: 1 }] }, other)).status).toBe(404);
    expect((await Product.findById(rod.id)).stockQty).toBe(110);
  });
});
