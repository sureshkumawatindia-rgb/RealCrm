jest.mock('../integrations/google/idToken', () => require('./helpers/fakeGoogle'));

const Order = require('../models/Order');
const Organization = require('../models/Organization');
const OrganizationMember = require('../models/OrganizationMember');
const StockSerial = require('../models/StockSerial');
const User = require('../models/User');
const { financialYear } = require('../utils/money');
const { api, bearer, login, inviteAndJoin } = require('./helpers/api');

// agreem360 ERP → Sales (Phase 1D of docs/SUITE_10_PHASES_PLAN.md; D159, docs/ERP.md section 6): price
// lists (a customer's prices; the counter's default list), the counter bill (order, stock, tax invoice
// and payment in one go; rates with GST in them; never below zero), delivery challans (goods out,
// part back in the same pieces, the rest invoiced without taking stock twice, cancelled, reopened
// when its order is cancelled), sales returns (the credit note with the goods back at their cost),
// and who may do what.
const FY = financialYear().slice(2);

describe('ERP sales', () => {
  let owner;
  let organizationId;
  const get = (url, who = owner) => api().get(`/api/v1${url}`).set(bearer(who.token));
  const post = (url, body = {}, who = owner) => api().post(`/api/v1${url}`).set(bearer(who.token)).send(body);
  const patch = (url, body, who = owner) => api().patch(`/api/v1${url}`).set(bearer(who.token)).send(body);
  const stockOf = async (id) => (await get(`/erp/stock/${id}`)).body.data.product;
  let bulb;
  let fan;
  let dealer;
  let retail;
  let mehta;
  let counterA;

  beforeAll(async () => {
    owner = await login('sales-owner@example.com');
    organizationId = owner.data.organizationId;
    await Organization.updateOne({ _id: organizationId }, { $set: { 'suite.early': ['erp'], gstin: '08AAACR5055K1Z7', address: 'MI Road, Jaipur', name: 'Rathore Electricals' } });
    expect((await post('/suite/erp/on')).status).toBe(200);
    bulb = (await post('/products', { name: 'LED bulb 9W', unit: 'pcs', pricePaise: 5000, gstRatePct: 18, hsnSac: '8539' })).body.data;
    fan = (await post('/products', { name: 'Ceiling fan', unit: 'pcs', pricePaise: 200000, gstRatePct: 18 })).body.data;
    await patch(`/erp/stock/${bulb.id}`, { units: [{ name: 'box', factor: 10 }] });
    await patch(`/erp/stock/${fan.id}`, { tracking: 'serial' });
    await post('/erp/stock/opening', { productId: bulb.id, quantity: 100, unitCostPaise: 3000 });
    await post('/erp/stock/opening', { productId: fan.id, quantity: 3, unitCostPaise: 150000, serials: ['FAN-1', 'FAN-2', 'FAN-3'] });
    mehta = (await post('/contacts', { name: 'Rajesh Mehta', company: 'Mehta Electric Stores', phone: '9829012345', gstin: '08AAAPM1234C1Z2', city: 'Jaipur' })).body.data;
  });

  it('keeps price lists: a discount off the selling price, own rates, one default, a customer on a list', async () => {
    const made = await post('/erp/price-lists', { name: 'Dealer', discountPct: 10 });
    expect(made.status).toBe(201);
    dealer = made.body.data;
    retail = (await post('/erp/price-lists', { name: 'Retail', isDefault: true })).body.data;
    expect(retail.isDefault).toBe(true);
    expect((await post('/erp/price-lists', { name: 'dealer' })).body.code).toBe('PRICE_LIST_EXISTS');
    const withRate = (await post(`/erp/price-lists/${dealer.id}/items`, { productId: fan.id, pricePaise: 170000 })).body.data;
    expect(withRate.rates).toEqual([expect.objectContaining({ name: 'Ceiling fan', sellingPricePaise: 200000, pricePaise: 170000 })]);
    const onList = (await post(`/erp/price-lists/${dealer.id}/customers`, { contactId: mehta.id, on: true })).body.data;
    expect(onList.customers.map((c) => c.name)).toEqual(['Rajesh Mehta']);
    const forMehta = (await get(`/erp/price-lists/for?contactId=${mehta.id}`)).body.data.priceList;
    expect(forMehta).toMatchObject({ name: 'Dealer', discountPct: 10, prices: { [fan.id]: 170000 } });
    // Another default takes it over.
    const wholesale = (await post('/erp/price-lists', { name: 'Wholesale', discountPct: 15, isDefault: true })).body.data;
    const lists = (await get('/erp/price-lists')).body.data;
    expect(lists.filter((l) => l.isDefault).map((l) => l.name)).toEqual(['Wholesale']);
    expect(lists.find((l) => l.name === 'Dealer')).toMatchObject({ customers: 1, items: 1 });
    await patch(`/erp/price-lists/${retail.id}`, { isDefault: true });
    await patch(`/erp/price-lists/${wholesale.id}`, { active: false });
    const rates = (await get(`/erp/sales/products?q=bulb&priceListId=${dealer.id}`)).body.data;
    expect(rates[0]).toMatchObject({ name: 'LED bulb 9W', pricePaise: 5000, ratePaise: 4500, quantity: 100, units: [{ name: 'box', factor: 10 }] });
  });

  it('a counter bill: order, stock out, tax invoice and the payment in one go, with the change', async () => {
    const res = await post('/erp/counter', { items: [{ productId: bulb.id, unit: 'box', quantity: 2 }], payment: { method: 'cash', amountPaise: 120000 } });
    expect(res.status).toBe(201);
    counterA = res.body.data;
    expect(counterA.order).toMatchObject({ source: 'counter', stage: 'Payment Collected', paymentStatus: 'paid', amountPaidPaise: 118000 });
    expect(counterA.order.billTo.name).toBe('Walk-in customer');
    expect(counterA.order.items[0]).toMatchObject({ unit: 'box', quantity: 2, unitPricePaise: 50000, taxablePaise: 100000, cgstPaise: 9000, sgstPaise: 9000 });
    expect(counterA.invoice.number).toBe(`INV/${FY}/0001`);
    expect(counterA).toMatchObject({ paidPaise: 118000, changePaise: 2000, duePaise: 0, priceList: { name: 'Retail' } });
    expect(await stockOf(bulb.id)).toMatchObject({ quantity: 80 });
    const moves = (await get(`/erp/stock/moves?productId=${bulb.id}&kind=sale`)).body.data.items;
    expect(moves[0]).toMatchObject({ quantity: -20, entered: { quantity: 2, unit: 'box' }, unitCostPaise: 3000, ref: { kind: 'order', number: counterA.order.number } });
    const list = (await get('/erp/counter')).body.data.items;
    expect(list[0]).toMatchObject({ number: counterA.order.number, invoice: { number: counterA.invoice.number }, duePaise: 0 });
  });

  it('a counter bill takes rates with GST in them, a customer\'s list, and never sells below zero', async () => {
    const mrp = (await post('/erp/counter', { inclusive: true, items: [{ productId: bulb.id, quantity: 1, unitPricePaise: 5900 }], payment: { method: 'upi', amountPaise: 5900, reference: 'UPI-77' } })).body.data;
    expect(mrp.order.items[0]).toMatchObject({ unitPricePaise: 5000 });
    expect(mrp.order.totals.grandTotalPaise).toBe(5900);
    const dealerSale = (await post('/erp/counter', { customer: { contactId: mehta.id }, items: [{ productId: bulb.id, quantity: 10 }, { productId: fan.id, quantity: 1, serials: ['FAN-2'] }] })).body.data;
    expect(dealerSale.priceList.name).toBe('Dealer');
    expect(dealerSale.order.items.map((i) => i.unitPricePaise)).toEqual([4500, 170000]);
    expect(dealerSale.order.billTo).toMatchObject({ name: 'Rajesh Mehta', gstin: '08AAAPM1234C1Z2' });
    expect(dealerSale.order.stage).toBe('Delivered'); // nothing paid yet: it is due
    expect(dealerSale.duePaise).toBe(dealerSale.order.totals.grandTotalPaise);
    expect((await StockSerial.findOne({ serial: 'FAN-2' })).status).toBe('out');
    const orders = await Order.countDocuments({ organizationId });
    const short = await post('/erp/counter', { items: [{ productId: bulb.id, quantity: 500 }] });
    expect(short.status).toBe(409);
    expect(short.body.code).toBe('NOT_ENOUGH_STOCK');
    expect(await Order.countDocuments({ organizationId })).toBe(orders); // nothing was made
    expect(await stockOf(bulb.id)).toMatchObject({ quantity: 69 });
  });

  it('a delivery challan sends goods out; part comes back; the rest is invoiced without taking stock twice', async () => {
    const res = await post('/erp/challans', { contactId: mehta.id, purpose: 'supply', items: [{ productId: bulb.id, quantity: 30 }], transport: { transporter: 'Shree Logistics', vehicleNumber: 'RJ14 GA 1234' } });
    expect(res.status).toBe(201);
    const challan = res.body.data;
    expect(challan).toMatchObject({ number: `DC/${FY}/0001`, status: 'open', valuePaise: 135000 }); // 30 × ₹45 (Dealer)
    expect(challan.party).toMatchObject({ name: 'Rajesh Mehta', stateCode: '08' });
    expect(await stockOf(bulb.id)).toMatchObject({ quantity: 39 });
    const line = challan.items[0];
    const back = await post(`/erp/challans/${challan.id}/return`, { items: [{ lineId: line.id, quantity: 10 }] });
    expect(back.body.data).toMatchObject({ status: 'partly_returned' });
    expect(back.body.data.items[0]).toMatchObject({ returnedQty: 10, outQty: 20 });
    expect(await stockOf(bulb.id)).toMatchObject({ quantity: 49 });
    expect((await post(`/erp/challans/${challan.id}/return`, { items: [{ lineId: line.id, quantity: 25 }] })).body.code).toBe('MORE_THAN_OUT');
    expect((await post(`/erp/challans/${challan.id}/cancel`)).body.code).toBe('CHALLAN_IN_USE');
    const pdf = await get(`/erp/challans/${challan.id}/pdf`);
    expect(pdf.headers['content-type']).toBe('application/pdf');

    const invoiced = (await post(`/erp/challans/${challan.id}/invoice`)).body.data;
    expect(invoiced.challan).toMatchObject({ status: 'invoiced', orderNumber: invoiced.order.number });
    expect(invoiced.order).toMatchObject({ source: 'challan', stage: 'Delivered', stockReduced: true });
    expect(invoiced.order.items[0]).toMatchObject({ quantity: 20, unitPricePaise: 4500 });
    expect(invoiced.invoice.number).toBe(`INV/${FY}/0004`);
    expect(await stockOf(bulb.id)).toMatchObject({ quantity: 49 }); // the goods left on the challan
    // Its order moved back and cancelled: stock stays as it is; the challan is open again.
    expect((await post(`/orders/${invoiced.order.id}/stage`, { stage: 'Processing' })).status).toBe(200);
    expect(await stockOf(bulb.id)).toMatchObject({ quantity: 49 });
    expect((await post(`/orders/${invoiced.order.id}/stage`, { stage: 'Cancelled', cancelReason: 'Wrong customer' })).status).toBe(200);
    const reopened = (await get(`/erp/challans/${challan.id}`)).body.data;
    expect(reopened).toMatchObject({ status: 'partly_returned', orderId: null });
    expect(reopened.items[0]).toMatchObject({ invoicedQty: 0, outQty: 20 });
    expect(await stockOf(bulb.id)).toMatchObject({ quantity: 49 });
  });

  it('job work comes back (never invoiced); a challan untouched is cancelled; pieces come back as they went', async () => {
    const job = (await post('/erp/challans', { party: { name: 'Sharma Repair Works', city: 'Jaipur' }, purpose: 'job_work', items: [{ productId: fan.id, quantity: 2 }] })).body.data;
    expect(job.number).toBe(`DC/${FY}/0002`);
    expect((await post(`/erp/challans/${job.id}/invoice`)).body.code).toBe('NOT_FOR_SALE');
    const outSerials = (await StockSerial.find({ status: 'out', productId: fan.id }).lean()).map((s) => s.serial).sort();
    expect(outSerials).toEqual(['FAN-1', 'FAN-2', 'FAN-3']);
    const back = (await post(`/erp/challans/${job.id}/return`, { items: [{ lineId: job.items[0].id, quantity: 1, serials: ['FAN-3'] }] })).body.data;
    expect(back.status).toBe('partly_returned');
    expect((await StockSerial.findOne({ serial: 'FAN-3' })).status).toBe('in');
    expect((await StockSerial.findOne({ serial: 'FAN-1' })).status).toBe('out');
    const mistake = (await post('/erp/challans', { contactId: mehta.id, items: [{ productId: bulb.id, quantity: 5 }] })).body.data;
    expect(await stockOf(bulb.id)).toMatchObject({ quantity: 44 });
    expect((await post(`/erp/challans/${mistake.id}/cancel`, { reason: 'Typed twice' })).body.data.status).toBe('cancelled');
    expect(await stockOf(bulb.id)).toMatchObject({ quantity: 49 });
    const out = (await get('/erp/challans?status=out')).body.data.items.map((c) => c.number).sort();
    expect(out).toEqual([`DC/${FY}/0001`, `DC/${FY}/0002`]);
  });

  it('a sales return: the credit note, and the goods back into stock at the cost they left at', async () => {
    const info = (await get(`/erp/returns/invoice/${counterA.invoice.id}`)).body.data;
    expect(info.lines[0]).toMatchObject({ name: 'LED bulb 9W', unit: 'box', leftQty: 2, stockOutQty: 2 });
    expect((await get('/erp/returns/invoices?q=Walk-in')).body.data.map((i) => i.number)).toContain(counterA.invoice.number);
    const tooMany = await post('/erp/returns', { invoiceId: counterA.invoice.id, lines: [{ index: 0, quantity: 3 }], reason: 'Faulty' });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.code).toBe('NOT_OUT');
    const res = await post('/erp/returns', { invoiceId: counterA.invoice.id, lines: [{ index: 0, quantity: 1 }], reason: 'Faulty' });
    expect(res.status).toBe(201);
    expect(res.body.data.salesReturn).toMatchObject({ number: `SR/${FY}/0001`, restock: true, creditNoteNumber: `CN/${FY}/0001`, totalPaise: 59000 });
    expect(res.body.data.salesReturn.lines[0]).toMatchObject({ quantity: 1, restocked: 1, valuePaise: 30000 });
    expect(await stockOf(bulb.id)).toMatchObject({ quantity: 59 });
    const moves = (await get(`/erp/stock/moves?productId=${bulb.id}&kind=sale_return`)).body.data.items;
    expect(moves[0]).toMatchObject({ quantity: 10, unitCostPaise: 3000, ref: { kind: 'return', number: `CN/${FY}/0001` } });
    const after = (await get(`/erp/returns/invoice/${counterA.invoice.id}`)).body.data;
    expect(after.lines[0]).toMatchObject({ leftQty: 1, stockOutQty: 1 });
    // Kept by the customer, or damaged: the credit note alone.
    const moneyOnly = (await post('/erp/returns', { invoiceId: counterA.invoice.id, lines: [{ index: 0, quantity: 1 }], restock: false, reason: 'Discount after sale' })).body.data;
    expect(moneyOnly.salesReturn).toMatchObject({ restock: false, creditNoteNumber: `CN/${FY}/0002` });
    expect(await stockOf(bulb.id)).toMatchObject({ quantity: 59 });
    expect((await get('/erp/returns')).body.data.items).toHaveLength(2);
  });

  it('needs the Sales module; a challan\'s cancel needs the right to delete; returns are for owners and admins; another company sees none', async () => {
    const agent = await inviteAndJoin(owner.token, 'sales-agent@example.com');
    expect((await get('/erp/counter', agent)).status).toBe(403);
    // A customer's prices reach the quotation editor of anyone in the company.
    expect((await get(`/erp/price-lists/for?contactId=${mehta.id}`, agent)).body.data.priceList.name).toBe('Dealer');
    const user = await User.findOne({ email: 'sales-agent@example.com' });
    await OrganizationMember.updateOne({ userId: user._id, organizationId }, { $set: { modules: ['sales'] } });
    const sale = await post('/erp/counter', { items: [{ productId: bulb.id, quantity: 1 }], payment: { amountPaise: 5000 } }, agent);
    expect(sale.status).toBe(201);
    expect(sale.body.data.invoice.number).toBeTruthy();
    const challan = (await post('/erp/challans', { party: { name: 'Walk-in' }, items: [{ productId: bulb.id, quantity: 1 }] }, agent)).body.data;
    expect((await post(`/erp/challans/${challan.id}/cancel`, {}, agent)).status).toBe(403);
    expect((await post('/erp/returns', { invoiceId: sale.body.data.invoice.id, lines: [{ index: 0, quantity: 1 }] }, agent)).status).toBe(403);
    expect((await post('/erp/price-lists', { name: 'Agent list' }, agent)).status).toBe(201);

    const other = await login('sales-other@example.com');
    await Organization.updateOne({ _id: other.data.organizationId }, { $set: { 'suite.early': ['erp'], gstin: '27AAACR5055K1Z5', address: 'Pune' } });
    await post('/suite/erp/on', {}, other);
    expect((await get('/erp/challans', other)).body.data.items).toEqual([]);
    expect((await get(`/erp/challans/${challan.id}`, other)).status).toBe(404);
    expect((await get(`/erp/returns/invoice/${counterA.invoice.id}`, other)).status).toBe(404);
    expect((await post('/erp/counter', { items: [{ productId: bulb.id, quantity: 1 }] }, other)).status).toBe(404);
    expect((await get(`/erp/price-lists/${dealer.id}`, other)).status).toBe(404);
  });
});
