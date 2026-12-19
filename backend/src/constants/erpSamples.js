// agreem360 ERP's sample companies (1G; D163; docs/ERP.md section 9): made-up data for each of the
// ten kinds of business on the website (index.html?product=erp), so a company sees ERP filled the
// way its business works. Every name, GSTIN ("ZZS" in place of a PAN's letters), phone (+91 90000…)
// and number is made up. Amounts are paise; rates are before GST; GST rates as in 2026.
//
// A product: key, name, unit, HSN, GST %, selling and buying rate; opening stock (quantity, or
// batches with days to expiry, or serial numbers) and where; its reorder level; units; barcode.
// made: it is made here (its bill of materials is in bom). Lines are [product key, quantity].

const KINDS = Object.freeze({
  manufacturing: {
    company: 'Rathore Steel Furniture', city: 'Jaipur', state: 'Rajasthan', gstin: '08ZZSFR1001A1Z1', address: 'Plot 12, VKI Area, Road No. 5',
    godowns: [{ key: 'factory', name: 'Factory store', code: 'FAC' }],
    products: [
      { key: 'steel', name: 'MS sheet 18 gauge', unit: 'kg', hsnSac: '7209', gst: 18, buy: 7200, opening: 600, godown: 'factory', reorder: 150 },
      { key: 'hinge', name: 'Hinge 4 inch', unit: 'pcs', hsnSac: '8302', gst: 18, buy: 1200, opening: 200, godown: 'factory', reorder: 50 },
      { key: 'lock', name: 'Almirah lock', unit: 'pcs', hsnSac: '8301', gst: 18, buy: 9500, opening: 40, godown: 'factory', reorder: 10 },
      { key: 'paint', name: 'Powder coat paint', unit: 'kg', hsnSac: '3208', gst: 18, buy: 32000, opening: 25, godown: 'factory', reorder: 5 },
      { key: 'almirah', name: 'Steel almirah 4 ft', unit: 'pcs', hsnSac: '9403', gst: 18, sell: 1250000, made: true },
      { key: 'table', name: 'Steel office table', unit: 'pcs', hsnSac: '9403', gst: 18, sell: 850000, buy: 520000, opening: 6 },
      { key: 'scrap', name: 'Steel scrap', unit: 'kg', hsnSac: '7204', gst: 18, buy: 2800 },
    ],
    suppliers: [
      { key: 's1', name: 'Shree Balaji Steels', gstin: '08ZZSFB1002A1Z2', city: 'Jaipur', creditDays: 30 },
      { key: 's2', name: 'Kalyan Hardware Mart', gstin: '08ZZSFK1003A1Z3', city: 'Jodhpur', creditDays: 15 },
    ],
    customers: [
      { key: 'c1', name: 'Ramesh Gupta', company: 'Gupta Furniture House', gstin: '08ZZSPG1004A1Z4', city: 'Ajmer' },
      { key: 'c2', name: 'Neha Sharma', company: 'Sharma Office Solutions', gstin: '06ZZSPS1005A1Z5', city: 'Gurugram' },
    ],
    bom: { make: 'almirah', outputQty: 1, items: [['steel', 22], ['hinge', 4], ['lock', 1], ['paint', 0.6]], scrap: [['scrap', 1.5]], other: [['Labour', 45000], ['Power', 6000]] },
    production: [{ quantity: 6, finish: true, from: 'factory' }, { quantity: 4, from: 'factory' }],
    purchase: { supplier: 's1', items: [['steel', 300, 7200], ['paint', 10, 32000]], billNo: 'SBS/2611', pay: 'half', godown: 'factory' },
    openOrder: { supplier: 's2', items: [['hinge', 150, 1200], ['lock', 30, 9500]] },
    sales: [{ customer: 'c1', items: [['almirah', 2]], pay: 'upi', godown: 'factory' }, { customer: 'c2', items: [['table', 1]] }],
    expense: { ledger: 'Rent', amount: 2500000, gst: 18, narration: 'Factory rent' },
  },

  trading: {
    company: 'Agarwal Traders', city: 'Indore', state: 'Madhya Pradesh', gstin: '23ZZSFA2001A1Z1', address: '45, Siyaganj Main Road',
    godowns: [{ key: 'second', name: 'Godown 2, Loha Mandi', code: 'LMD' }],
    products: [
      { key: 'detergent', name: 'Detergent powder 1 kg', unit: 'pcs', hsnSac: '3402', gst: 18, sell: 9500, buy: 7800, opening: 400, reorder: 100, units: [{ name: 'carton', factor: 20 }] },
      { key: 'oil', name: 'Mustard oil 1 L', unit: 'pcs', hsnSac: '1514', gst: 5, sell: 17500, buy: 15200, opening: 240, reorder: 60, units: [{ name: 'carton', factor: 12 }] },
      { key: 'rice', name: 'Basmati rice 25 kg bag', unit: 'bag', hsnSac: '1006', gst: 5, sell: 210000, buy: 182000, opening: 40, godown: 'second', reorder: 10 },
      { key: 'biscuit', name: 'Glucose biscuits (carton of 48)', unit: 'carton', hsnSac: '1905', gst: 5, sell: 52000, buy: 44500, opening: 60, godown: 'second', reorder: 15 },
      { key: 'toothpaste', name: 'Toothpaste 150 g', unit: 'pcs', hsnSac: '3306', gst: 5, sell: 9800, buy: 8100, opening: 288, reorder: 72, units: [{ name: 'box', factor: 36 }] },
      { key: 'tea', name: 'Tea 1 kg pack', unit: 'pcs', hsnSac: '0902', gst: 5, sell: 52000, buy: 45500, opening: 80, reorder: 20 },
    ],
    suppliers: [
      { key: 's1', name: 'Mehta Distributors', gstin: '23ZZSFM2002A1Z2', city: 'Indore', creditDays: 21 },
      { key: 's2', name: 'Bharat Oil Mills', gstin: '23ZZSFB2003A1Z3', city: 'Bhopal', creditDays: 30 },
    ],
    customers: [
      { key: 'c1', name: 'Sunil Jain', company: 'Jain Kirana Store', gstin: '23ZZSPJ2004A1Z4', city: 'Indore' },
      { key: 'c2', name: 'Ketan Patel', company: 'Patel Super Mart', gstin: '23ZZSPP2005A1Z5', city: 'Dewas' },
    ],
    priceList: { name: 'Retailer', discountPct: 4, customers: ['c1', 'c2'] },
    purchase: { supplier: 's2', items: [['oil', 120, 15200]], billNo: 'BOM/7781', pay: 'full' },
    openOrder: { supplier: 's1', items: [['detergent', 200, 7800], ['toothpaste', 144, 8100]] },
    sales: [{ customer: 'c1', items: [['detergent', 40], ['tea', 10]] }, { customer: 'c2', items: [['oil', 24], ['toothpaste', 72]], pay: 'upi' }],
    challan: { customer: 'c2', purpose: 'supply', items: [['biscuit', 10]], godown: 'second' },
    expense: { ledger: 'Rent', amount: 1800000, gst: 18, narration: 'Godown rent' },
  },

  retail: {
    company: 'Sai Super Bazaar', city: 'Pune', state: 'Maharashtra', gstin: '27ZZSFS3001A1Z1', address: 'Shop 4, Kothrud Market',
    godowns: [{ key: 'shop', name: 'Shop floor', code: 'SHOP' }],
    products: [
      { key: 'atta', name: 'Wheat atta 10 kg', unit: 'pcs', hsnSac: '1101', gst: 5, sell: 46000, buy: 41000, opening: 50, reorder: 15, barcode: '8909000000011' },
      { key: 'sugar', name: 'Sugar 1 kg', unit: 'pcs', hsnSac: '1701', gst: 5, sell: 4800, buy: 4300, opening: 120, reorder: 40, barcode: '8909000000028' },
      { key: 'dal', name: 'Toor dal 1 kg', unit: 'pcs', hsnSac: '0713', gst: 5, sell: 16500, buy: 14800, opening: 80, reorder: 25, barcode: '8909000000035' },
      { key: 'soap', name: 'Bath soap (pack of 4)', unit: 'pcs', hsnSac: '3401', gst: 5, sell: 18000, buy: 15200, opening: 60, reorder: 20, barcode: '8909000000042' },
      { key: 'shampoo', name: 'Shampoo 180 ml', unit: 'pcs', hsnSac: '3305', gst: 5, sell: 19500, buy: 16400, opening: 48, reorder: 12, barcode: '8909000000059' },
      { key: 'tea', name: 'Tea 250 g', unit: 'pcs', hsnSac: '0902', gst: 5, sell: 14000, buy: 12200, opening: 70, reorder: 20, barcode: '8909000000066' },
    ],
    suppliers: [
      { key: 's1', name: 'Pune Wholesale Mart', gstin: '27ZZSFP3002A1Z2', city: 'Pune', creditDays: 15 },
      { key: 's2', name: 'Kumar Agencies', gstin: '27ZZSFK3003A1Z3', city: 'Pimpri', creditDays: 7 },
    ],
    customers: [{ key: 'c1', name: 'Rahul Deshmukh', company: 'Deshmukh Caterers', gstin: '27ZZSPD3004A1Z4', city: 'Pune' }],
    transfers: [{ to: 'shop', items: [['atta', 20], ['sugar', 40], ['soap', 20], ['shampoo', 12]] }],
    purchase: { supplier: 's1', items: [['sugar', 100, 4300], ['dal', 50, 14800]], billNo: 'PWM/0932', pay: 'full', mode: 'upi' },
    openOrder: { supplier: 's2', items: [['atta', 40, 41000]] },
    sales: [
      { items: [['atta', 2], ['sugar', 5]], pay: 'cash', godown: 'shop' },
      { items: [['soap', 2], ['shampoo', 1]], pay: 'upi', godown: 'shop' },
      { items: [['dal', 3], ['tea', 2]], pay: 'cash' },
      { customer: 'c1', items: [['atta', 10], ['sugar', 20]] },
    ],
    expense: { ledger: 'Electricity', amount: 620000, gst: 0, narration: 'Electricity bill' },
  },

  pharma: {
    company: 'Shree Ganesh Medical Agencies', city: 'Lucknow', state: 'Uttar Pradesh', gstin: '09ZZSFG4001A1Z1', address: '18, Aminabad Road',
    godowns: [{ key: 'cold', name: 'Cold room', code: 'COLD' }],
    products: [
      { key: 'para', name: 'Paracetamol 650 mg (strip of 15)', unit: 'strip', hsnSac: '3004', gst: 5, sell: 3200, buy: 2400, tracking: 'batch', reorder: 100, batches: [['PCM2401', 420, 300], ['PCM2309', 25, 60]] },
      { key: 'amox', name: 'Amoxicillin 500 mg (strip of 10)', unit: 'strip', hsnSac: '3004', gst: 5, sell: 9500, buy: 7300, tracking: 'batch', reorder: 40, batches: [['AMX112', 300, 150]] },
      { key: 'syrup', name: 'Cough syrup 100 ml', unit: 'bottle', hsnSac: '3004', gst: 5, sell: 11500, buy: 8600, tracking: 'batch', reorder: 30, batches: [['CS7781', 210, 120]] },
      { key: 'insulin', name: 'Insulin pen 3 ml', unit: 'pcs', hsnSac: '3004', gst: 5, sell: 42000, buy: 34500, tracking: 'batch', reorder: 10, batches: [['INS0442', 160, 40]], godown: 'cold' },
      { key: 'gloves', name: 'Surgical gloves (box of 50)', unit: 'box', hsnSac: '4015', gst: 5, sell: 32000, buy: 25500, opening: 40, reorder: 10 },
      { key: 'thermo', name: 'Digital thermometer', unit: 'pcs', hsnSac: '9025', gst: 18, sell: 25000, buy: 17500, tracking: 'serial', serials: ['DT-1001', 'DT-1002', 'DT-1003', 'DT-1004', 'DT-1005', 'DT-1006', 'DT-1007', 'DT-1008'] },
    ],
    suppliers: [
      { key: 's1', name: 'Avadh Pharma Distributors', gstin: '09ZZSFA4002A1Z2', city: 'Lucknow', creditDays: 30 },
      { key: 's2', name: 'Medicare Surgicals', gstin: '09ZZSFM4003A1Z3', city: 'Kanpur', creditDays: 15 },
    ],
    customers: [
      { key: 'c1', name: 'Dr. Anil Saxena', company: 'City Care Hospital', gstin: '09ZZSPC4004A1Z4', city: 'Lucknow' },
      { key: 'c2', name: 'Vikas Verma', company: 'Verma Medical Store', gstin: '09ZZSPV4005A1Z5', city: 'Barabanki' },
    ],
    purchase: { supplier: 's1', items: [['para', 200, 2400, { batchNo: 'PCM2412', days: 540 }]], billNo: 'APD/5521', pay: 'half' },
    openOrder: { supplier: 's2', items: [['gloves', 30, 25500]] },
    sales: [
      { customer: 'c1', items: [['gloves', 10], ['amox', 20]] },
      { customer: 'c2', items: [['para', 50], ['syrup', 12]], pay: 'upi' },
      { items: [['thermo', 1]], pay: 'cash' },
    ],
    expense: { ledger: 'Rent', amount: 1500000, gst: 18, narration: 'Shop rent' },
  },

  food: {
    company: 'Annapurna Namkeen Udyog', city: 'Bikaner', state: 'Rajasthan', gstin: '08ZZSFA5001A1Z1', address: 'E-71, Karni Industrial Area',
    godowns: [{ key: 'finished', name: 'Finished goods store', code: 'FG' }],
    products: [
      { key: 'besan', name: 'Besan (gram flour)', unit: 'kg', hsnSac: '1106', gst: 5, buy: 8500, opening: 400, reorder: 100 },
      { key: 'oil', name: 'Groundnut oil', unit: 'ltr', hsnSac: '1508', gst: 5, buy: 16500, opening: 200, reorder: 50 },
      { key: 'masala', name: 'Namkeen masala mix', unit: 'kg', hsnSac: '0910', gst: 5, buy: 22000, opening: 40, reorder: 10 },
      { key: 'pouch', name: 'Printed pouch 200 g', unit: 'pcs', hsnSac: '3923', gst: 18, buy: 150, opening: 5000, reorder: 1000 },
      { key: 'bhujia', name: 'Bikaneri bhujia 200 g', unit: 'pcs', hsnSac: '2106', gst: 5, sell: 6000, tracking: 'batch', made: true },
      { key: 'mixture', name: 'Navratan mixture 200 g', unit: 'pcs', hsnSac: '2106', gst: 5, sell: 6500, buy: 3800, tracking: 'batch', batches: [['NM2411', 150, 300]], godown: 'finished' },
      { key: 'broken', name: 'Broken namkeen (cattle feed)', unit: 'kg', hsnSac: '2309', gst: 5, buy: 2000 },
    ],
    suppliers: [
      { key: 's1', name: 'Marudhar Agro Mills', gstin: '08ZZSFM5002A1Z2', city: 'Bikaner', creditDays: 15 },
      { key: 's2', name: 'Rajasthan Packaging Co.', gstin: '08ZZSFR5003A1Z3', city: 'Jaipur', creditDays: 30 },
    ],
    customers: [
      { key: 'c1', name: 'Manoj Khandelwal', company: 'Mahalaxmi Distributors', gstin: '08ZZSPM5004A1Z4', city: 'Jaipur' },
      { key: 'c2', name: 'Arjun Malhotra', company: 'Delhi Snacks Wholesale', gstin: '07ZZSPD5005A1Z5', city: 'Delhi' },
    ],
    bom: { make: 'bhujia', outputQty: 100, items: [['besan', 13], ['oil', 6], ['masala', 1.2], ['pouch', 102]], scrap: [['broken', 0.8]], other: [['Labour', 40000], ['Gas', 15000]] },
    production: [{ quantity: 500, finish: true, batch: 'BB', days: 120, into: 'finished' }, { quantity: 300 }],
    purchase: { supplier: 's1', items: [['besan', 300, 8500], ['oil', 100, 16500]], billNo: 'MAM/3304', pay: 'full' },
    openOrder: { supplier: 's2', items: [['pouch', 10000, 150]] },
    sales: [{ customer: 'c1', items: [['bhujia', 200]], godown: 'finished' }, { customer: 'c2', items: [['bhujia', 100], ['mixture', 100]], pay: 'upi', godown: 'finished' }],
    expense: { ledger: 'Electricity', amount: 1250000, gst: 0, narration: 'Electricity bill, factory' },
  },

  textile: {
    company: 'Surat Shirts & Co.', city: 'Surat', state: 'Gujarat', gstin: '24ZZSFS6001A1Z1', address: '3rd floor, Ring Road Textile Market',
    godowns: [{ key: 'unit', name: 'Stitching unit', code: 'UNIT' }],
    products: [
      { key: 'fabric', name: 'Cotton shirting fabric', unit: 'mtr', hsnSac: '5208', gst: 5, buy: 14500, opening: 1200, godown: 'unit', reorder: 300 },
      { key: 'thread', name: 'Sewing thread cone', unit: 'pcs', hsnSac: '5204', gst: 5, buy: 6500, opening: 60, godown: 'unit', reorder: 15 },
      { key: 'button', name: 'Shirt buttons (packet of 144)', unit: 'pkt', hsnSac: '9606', gst: 5, buy: 9000, opening: 40, godown: 'unit', reorder: 10 },
      { key: 'label', name: 'Woven label', unit: 'pcs', hsnSac: '5807', gst: 5, buy: 120, opening: 3000, godown: 'unit' },
      { key: 'shirt', name: 'Formal cotton shirt', unit: 'pcs', hsnSac: '6205', gst: 5, sell: 54900, made: true },
      { key: 'kurta', name: 'Cotton kurta', unit: 'pcs', hsnSac: '6211', gst: 5, sell: 69900, buy: 38000, opening: 80, godown: 'unit' },
      { key: 'cut', name: 'Fabric cut pieces', unit: 'kg', hsnSac: '6310', gst: 5, buy: 3500 },
    ],
    suppliers: [
      { key: 's1', name: 'Mahavir Textile Traders', gstin: '24ZZSFM6002A1Z2', city: 'Surat', creditDays: 45 },
      { key: 's2', name: 'Gujarat Trims House', gstin: '24ZZSFG6003A1Z3', city: 'Ahmedabad', creditDays: 30 },
    ],
    customers: [
      { key: 'c1', name: 'Pooja Shah', company: 'Fashion Point Retail', gstin: '24ZZSPF6004A1Z4', city: 'Vadodara' },
      { key: 'c2', name: 'Imran Shaikh', company: 'Mumbai Garment Hub', gstin: '27ZZSPM6005A1Z5', city: 'Mumbai' },
    ],
    bom: { make: 'shirt', outputQty: 1, items: [['fabric', 1.6], ['thread', 0.05], ['button', 0.09], ['label', 1]], scrap: [['cut', 0.08]], other: [['Stitching', 4500], ['Ironing and packing', 1200]] },
    production: [{ quantity: 120, finish: true, from: 'unit' }, { quantity: 200, from: 'unit' }],
    purchase: { supplier: 's1', items: [['fabric', 600, 14500]], billNo: 'MTT/1190', pay: 'half', godown: 'unit' },
    openOrder: { supplier: 's2', items: [['button', 30, 9000], ['thread', 40, 6500]] },
    sales: [{ customer: 'c1', items: [['shirt', 40]], godown: 'unit' }, { customer: 'c2', items: [['shirt', 50], ['kurta', 20]], pay: 'upi', godown: 'unit' }],
    challan: { party: 'Zari Embroidery Works', purpose: 'job_work', items: [['kurta', 10]], godown: 'unit' },
    expense: { ledger: 'Rent', amount: 3000000, gst: 18, narration: 'Shop and unit rent' },
  },

  engineering: {
    company: 'Precision Auto Components', city: 'Chakan, Pune', state: 'Maharashtra', gstin: '27ZZSCP7001A1Z1', address: 'Gat No. 210, Chakan MIDC Phase 2',
    godowns: [{ key: 'shop', name: 'Machine shop', code: 'MS' }],
    products: [
      { key: 'bar', name: 'MS round bar 50 mm', unit: 'kg', hsnSac: '7214', gst: 18, buy: 6800, opening: 1500, reorder: 400 },
      { key: 'bearing', name: 'Ball bearing 6204', unit: 'pcs', hsnSac: '8482', gst: 18, buy: 8500, opening: 300, reorder: 80 },
      { key: 'key', name: 'Machine key 8 mm', unit: 'pcs', hsnSac: '7318', gst: 18, buy: 400, opening: 1000 },
      { key: 'pulley', name: 'V-belt pulley 6 inch', unit: 'pcs', hsnSac: '8483', gst: 18, sell: 95000, made: true },
      { key: 'shaft', name: 'Drive shaft assembly', unit: 'pcs', hsnSac: '8483', gst: 18, sell: 380000, made: true },
      { key: 'motor', name: 'Gear motor 0.5 HP', unit: 'pcs', hsnSac: '8501', gst: 18, sell: 1450000, buy: 1080000, tracking: 'serial', serials: ['GM-5501', 'GM-5502', 'GM-5503', 'GM-5504', 'GM-5505', 'GM-5506'] },
      { key: 'turnings', name: 'Steel turnings (scrap)', unit: 'kg', hsnSac: '7204', gst: 18, buy: 2500 },
    ],
    suppliers: [
      { key: 's1', name: 'Chakan Steel Suppliers', gstin: '27ZZSFC7002A1Z2', city: 'Chakan', creditDays: 30 },
      { key: 's2', name: 'Bharat Bearings', gstin: '27ZZSFB7003A1Z3', city: 'Pune', creditDays: 30 },
    ],
    customers: [
      { key: 'c1', name: 'Sanjay Kulkarni', company: 'Deccan Tractors Pvt Ltd', gstin: '27ZZSCD7004A1Z4', city: 'Pune' },
      { key: 'c2', name: 'Prakash Hegde', company: 'Karnataka Agro Machines', gstin: '29ZZSCK7005A1Z5', city: 'Hubballi' },
    ],
    boms: [
      { make: 'pulley', outputQty: 1, items: [['bar', 3.2]], scrap: [['turnings', 0.7]], other: [['Machining', 18000], ['Power', 3500]] },
      { make: 'shaft', outputQty: 1, items: [['pulley', 1], ['bearing', 2], ['key', 1], ['bar', 2.5]], other: [['Assembly', 25000]] },
    ],
    transfers: [{ to: 'shop', items: [['bar', 300]] }],
    production: [{ make: 'pulley', quantity: 40, finish: true }, { make: 'shaft', quantity: 10, finish: true }, { make: 'pulley', quantity: 60 }],
    purchase: { supplier: 's2', items: [['bearing', 200, 8500]], billNo: 'BB/4410', pay: 'full', mode: 'bank' },
    openOrder: { supplier: 's1', items: [['bar', 1000, 6800]] },
    sales: [{ customer: 'c1', items: [['shaft', 6]] }, { customer: 'c2', items: [['pulley', 15], ['motor', 2]], pay: 'upi' }],
    expense: { ledger: 'Electricity', amount: 4800000, gst: 0, narration: 'Electricity bill, machine shop' },
  },

  chemicals: {
    company: 'Ganga Polymers', city: 'Ahmedabad', state: 'Gujarat', gstin: '24ZZSFG8001A1Z1', address: 'Shed 7, Phase 4, Vatva GIDC',
    godowns: [{ key: 'plant', name: 'Moulding plant', code: 'PLT' }],
    products: [
      { key: 'pp', name: 'PP granules (moulding grade)', unit: 'kg', hsnSac: '3902', gst: 18, buy: 11200, opening: 2500, godown: 'plant', reorder: 500 },
      { key: 'colour', name: 'Colour masterbatch (blue)', unit: 'kg', hsnSac: '3206', gst: 18, buy: 26000, opening: 80, godown: 'plant', reorder: 20 },
      { key: 'handle', name: 'Bucket handle (MS wire)', unit: 'pcs', hsnSac: '7326', gst: 18, buy: 450, opening: 3000, godown: 'plant' },
      { key: 'bucket', name: 'Plastic bucket 15 L', unit: 'pcs', hsnSac: '3924', gst: 18, sell: 14500, made: true },
      { key: 'mug', name: 'Plastic mug 1 L', unit: 'pcs', hsnSac: '3924', gst: 18, sell: 3800, buy: 2200, opening: 600, godown: 'plant' },
      { key: 'regrind', name: 'PP regrind (scrap)', unit: 'kg', hsnSac: '3915', gst: 18, buy: 4500 },
    ],
    suppliers: [
      { key: 's1', name: 'Sabarmati Petrochem Traders', gstin: '24ZZSFS8002A1Z2', city: 'Ahmedabad', creditDays: 30 },
      { key: 's2', name: 'Vatva Wire Products', gstin: '24ZZSFV8003A1Z3', city: 'Ahmedabad', creditDays: 15 },
    ],
    customers: [
      { key: 'c1', name: 'Hitesh Bhatt', company: 'Rajkot Home Needs', gstin: '24ZZSPR8004A1Z4', city: 'Rajkot' },
      { key: 'c2', name: 'Alok Dubey', company: 'Indore Plastics Bazaar', gstin: '23ZZSPI8005A1Z5', city: 'Indore' },
    ],
    bom: { make: 'bucket', outputQty: 100, items: [['pp', 62], ['colour', 1.5], ['handle', 100]], scrap: [['regrind', 2.5]], other: [['Machine time', 45000], ['Power', 30000]] },
    production: [{ quantity: 1000, finish: true, from: 'plant' }, { quantity: 1500, from: 'plant' }],
    purchase: { supplier: 's1', items: [['pp', 1000, 11200]], billNo: 'SPT/6650', pay: 'half', godown: 'plant' },
    openOrder: { supplier: 's2', items: [['handle', 2000, 450]] },
    sales: [{ customer: 'c1', items: [['bucket', 300], ['mug', 200]], godown: 'plant' }, { customer: 'c2', items: [['bucket', 400]], pay: 'upi', godown: 'plant' }],
    expense: { ledger: 'Electricity', amount: 6500000, gst: 0, narration: 'Electricity bill, plant' },
  },

  construction: {
    company: 'Shivam Buildcon', city: 'Nagpur', state: 'Maharashtra', gstin: '27ZZSFS9001A1Z1', address: '2nd floor, Dharampeth Commercial Complex',
    godowns: [
      { key: 'gpt', name: 'Site: Green Park Towers', code: 'GPT' },
      { key: 'srv', name: 'Site: Sunrise Villas', code: 'SRV' },
    ],
    products: [
      { key: 'cement', name: 'Cement OPC 53 grade', unit: 'bag', hsnSac: '2523', gst: 18, buy: 34000, opening: 800, reorder: 200 },
      { key: 'tmt', name: 'TMT bar 12 mm', unit: 'kg', hsnSac: '7214', gst: 18, buy: 6100, opening: 6000, reorder: 1500 },
      { key: 'sand', name: 'River sand', unit: 'cft', hsnSac: '2505', gst: 5, buy: 6000, opening: 3000 },
      { key: 'bricks', name: 'Red bricks', unit: 'pcs', hsnSac: '6901', gst: 5, buy: 900, opening: 20000, reorder: 5000 },
      { key: 'tiles', name: 'Vitrified tiles 2x2 ft (box of 4)', unit: 'box', hsnSac: '6907', gst: 18, sell: 98000, buy: 72000, opening: 150 },
      { key: 'paint', name: 'Exterior emulsion 20 L', unit: 'pcs', hsnSac: '3209', gst: 18, buy: 520000, opening: 20 },
    ],
    suppliers: [
      { key: 's1', name: 'Vidarbha Cement Agency', gstin: '27ZZSFV9002A1Z2', city: 'Nagpur', creditDays: 15 },
      { key: 's2', name: 'Steel Point TMT', gstin: '27ZZSFS9003A1Z3', city: 'Nagpur', creditDays: 30 },
    ],
    customers: [{ key: 'c1', name: 'Anil Deshpande', company: '', gstin: '', city: 'Nagpur' }],
    transfers: [
      { to: 'gpt', items: [['cement', 300], ['tmt', 2500], ['sand', 1200]] },
      { to: 'srv', items: [['bricks', 8000], ['cement', 150]] },
    ],
    purchase: { supplier: 's1', items: [['cement', 500, 34000]], billNo: 'VCA/8817', pay: 'half' },
    openOrder: { supplier: 's2', items: [['tmt', 3000, 6100]] },
    sales: [{ customer: 'c1', items: [['tiles', 10]], pay: 'upi' }],
    expense: { ledger: 'Rent', amount: 2000000, gst: 18, narration: 'Site office rent' },
  },

  jewellery: {
    company: 'Shree Laxmi Jewellers', city: 'Jaipur', state: 'Rajasthan', gstin: '08ZZSFL0001A1Z1', address: '112, Johari Bazaar',
    godowns: [{ key: 'safe', name: 'Strong room', code: 'SAFE' }],
    products: [
      { key: 'gold', name: 'Gold 22K (916)', unit: 'gm', hsnSac: '7108', gst: 3, buy: 690000, opening: 500, godown: 'safe', reorder: 100 },
      { key: 'silver', name: 'Silver 925', unit: 'gm', hsnSac: '7106', gst: 3, buy: 9500, opening: 3000, godown: 'safe' },
      { key: 'stone', name: 'American diamond (CZ)', unit: 'pcs', hsnSac: '7104', gst: 3, buy: 1500, opening: 500, godown: 'safe' },
      { key: 'ring', name: 'Gold ring 22K (4 g)', unit: 'pcs', hsnSac: '7113', gst: 3, sell: 3100000, tracking: 'serial', made: true },
      { key: 'chain', name: 'Gold chain 22K (10 g)', unit: 'pcs', hsnSac: '7113', gst: 3, sell: 7600000, buy: 7050000, tracking: 'serial', serials: ['CH-2201', 'CH-2202', 'CH-2203', 'CH-2204', 'CH-2205'] },
      { key: 'anklet', name: 'Silver anklet pair (40 g)', unit: 'pcs', hsnSac: '7113', gst: 3, sell: 520000, buy: 410000, opening: 30 },
    ],
    suppliers: [
      { key: 's1', name: 'Jaipur Bullion House', gstin: '08ZZSFJ0002A1Z2', city: 'Jaipur', creditDays: 0 },
      { key: 's2', name: 'Johari Stone Traders', gstin: '08ZZSFJ0003A1Z3', city: 'Jaipur', creditDays: 15 },
    ],
    customers: [{ key: 'c1', name: 'Kavya Mehta', company: 'Kavya Gems & Jewels', gstin: '08ZZSPK0004A1Z4', city: 'Udaipur' }],
    bom: { make: 'ring', outputQty: 1, items: [['gold', 4.1], ['stone', 3]], other: [['Making charges', 45000], ['Hallmarking', 4500]] },
    production: [{ quantity: 10, finish: true, from: 'safe', serialPrefix: 'RG-10' }, { quantity: 20, from: 'safe' }],
    purchase: { supplier: 's1', items: [['gold', 200, 690000]], billNo: 'JBH/0371', pay: 'full', mode: 'bank', godown: 'safe' },
    openOrder: { supplier: 's2', items: [['stone', 300, 1500]] },
    sales: [{ items: [['ring', 2]], pay: 'card', godown: 'safe' }, { items: [['chain', 1]], pay: 'upi' }, { customer: 'c1', items: [['anklet', 10]] }],
    expense: { ledger: 'Rent', amount: 4000000, gst: 18, narration: 'Showroom rent' },
  },
});

const KIND_IDS = Object.freeze(Object.keys(KINDS));

module.exports = { KINDS, KIND_IDS };
