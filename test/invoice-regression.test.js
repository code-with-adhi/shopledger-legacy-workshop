const { test } = require('node:test');
const assert = require('node:assert/strict');
const invoice = require('../lib/invoice');
const orders = require('../lib/orders');
const pricing = require('../lib/pricing');

test('Invoice matches the recorded bill and line GST for mixed HSN slabs with SAVE10', () => {
  const items = [
    { name: 'Rice', hsn: '1006', price: 100, qty: 3 },
    { name: 'Ghee', hsn: '0405', price: 200, qty: 1 }
  ];
  const coupon = 'SAVE10';
  const order = orders.add({ nextOrderId: 1, orders: [] }, {
    ...pricing.computeTotals(items, coupon), items, coupon, date: '2024-01-15'
  });
  const { subtotal, discount, tax, total, cgst, sgst, rows } = invoice.computeInvoiceFigures(order);

  assert.deepEqual({ subtotal, discount, tax, total }, {
    subtotal: 500, discount: 50, tax: 35.10, total: 485.10
  });
  assert.deepEqual([cgst, sgst], [17.55, 17.55]);
  assert.deepEqual(rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]), [
    [5, 13.50], [12, 21.60]
  ]);
  const html = invoice.render(order);
  assert.match(html, /Invoice Total<\/td><td class="r">₹485\.10/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});
