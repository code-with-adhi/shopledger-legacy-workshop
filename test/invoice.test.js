const { test } = require('node:test');
const assert = require('node:assert/strict');
const invoice = require('../lib/invoice');
const orders = require('../lib/orders');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

function bill(items, coupon = '') {
  const db = { nextOrderId: 1, orders: [] };
  const totals = pricing.computeTotals(items, coupon);
  return orders.add(db, { ...totals, items, coupon, date: '2024-01-15' });
}

test('Invoice and billing agree for an undiscounted order at the default GST rate', () => {
  const order = bill([{ name: 'Tea', sku: 'TEA', hsn: '0902', price: 50, qty: 2 }]);

  assert.deepEqual(invoice.computeInvoiceFigures(order), {
    subtotal: 100, discount: 0, tax: 18, cgst: 9, sgst: 9, total: 118,
    rows: [{
      name: 'Tea', sku: 'TEA', hsn: '0902', qty: 2, price: 50,
      gstPercent: 18, line: 100, lineTax: 18
    }]
  });
  assert.equal(order.total, 118);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('Invoice uses the HSN slabs applied at billing', () => {
  const order = bill([
    { name: 'Rice', hsn: '1006', price: 100, qty: 1 },
    { name: 'Ghee', hsn: '0405', price: 200, qty: 1 }
  ]);
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.tax, 29);
  assert.equal(order.total, 329);
  assert.deepEqual(figures.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]), [
    [5, 5], [12, 24]
  ]);
  assert.equal(figures.tax, 29);
  assert.equal(figures.cgst, 14.50);
  assert.equal(figures.sgst, 14.50);
  assert.equal(figures.total, 329);

  const html = invoice.render(order);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹29\.00/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹329\.00/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('Invoice uses the capped percentage discount and applies GST after discount', () => {
  const order = bill([{ name: 'Tea', price: 2000, qty: 1 }], 'SAVE10');
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.discount, 150);
  assert.equal(order.tax, 333);
  assert.equal(order.total, 2183);
  assert.equal(figures.discount, 150);
  assert.equal(figures.tax, 333);
  assert.equal(figures.rows[0].lineTax, 333);
  assert.equal(figures.total, 2183);
});

test('Invoice reduces the GST base by the recorded flat discount', () => {
  const order = bill([{ name: 'Tea', price: 300, qty: 1 }], 'FLAT50');
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.discount, 50);
  assert.equal(order.tax, 45);
  assert.equal(order.total, 295);
  assert.equal(figures.discount, 50);
  assert.equal(figures.tax, 45);
  assert.equal(figures.rows[0].lineTax, 45);
  assert.equal(figures.total, 295);
});

test('Invoice preserves a recorded zero discount when the stored coupon is expired', () => {
  const order = { ...bill([{ name: 'Tea', price: 1000, qty: 1 }]), coupon: 'DIWALI20' };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.discount, 0);
  assert.equal(order.total, 1180);
  assert.equal(figures.discount, 0);
  assert.equal(figures.rows[0].lineTax, 180);
  assert.equal(figures.total, 1180);
});

test('Invoice preserves a historical discount and billed total after the coupon expires', () => {
  const order = {
    items: [{ name: 'Tea', price: 1000, qty: 1 }], coupon: 'DIWALI20',
    subtotal: 1000, discount: 200, tax: 144, total: 943.99
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.discount, 200);
  assert.equal(figures.tax, 144);
  assert.equal(figures.rows[0].lineTax, 144);
  assert.equal(figures.total, 944);
  const html = invoice.render(order);
  assert.match(html, /Invoice Total<\/td><td class="r">₹943\.99/);
  assert.match(html, /differs from Order Ledger recorded total \(₹943\.99\) by \+₹0\.01/);
});

test('Reconciliation flags a recorded GST discrepancy even when the total agrees', () => {
  const order = bill([{ name: 'Tea', price: 100, qty: 1 }]);
  order.tax = 17;

  const html = invoice.render(order);
  assert.match(html, /Total GST\)<\/td><td class="r">₹17\.00/);
  assert.match(html, /Line GST \(₹18\.00\) differs from Order Ledger recorded GST \(₹17\.00\)/);
  const { mismatchCount, rows } = reports.getGstReconciliation({ orders: [order] });
  assert.equal(mismatchCount, 1);
  assert.equal(rows[0].invoiceTax, 18);
  assert.equal(rows[0].ledgerTax, 17);
});

test('Invoice explains both discrepancies when recorded GST and total differ', () => {
  const order = bill([{ name: 'Tea', price: 100, qty: 1 }]);
  order.tax = 17;
  order.total = 117;

  const html = invoice.render(order);
  assert.match(html, /differs from Order Ledger recorded total \(₹117\.00\) by \+₹1\.00/);
  assert.match(html, /Line GST \(₹18\.00\) differs from Order Ledger recorded GST \(₹17\.00\)/);
});

test('Invoice uses decimal and zero GST rates as checkout does', () => {
  const order = bill([
    { name: 'Rice', price: 100, qty: 1, gstRate: 0.05 },
    { name: 'Exempt item', price: 100, qty: 1, gstRate: 0 }
  ]);
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.tax, 5);
  assert.equal(order.total, 205);
  assert.deepEqual(figures.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]), [
    [5, 5], [0, 0]
  ]);
  assert.equal(figures.tax, 5);
  assert.equal(figures.total, 205);
});

test('Invoice sums rounded line GST and splits the recorded tax', () => {
  const order = bill([
    { name: 'First item', price: 0.10, qty: 1, gstRate: 5 },
    { name: 'Second item', price: 0.10, qty: 1, gstRate: 5 }
  ]);
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.tax, 0.02);
  assert.equal(order.total, 0.22);
  assert.deepEqual(figures.rows.map(row => row.lineTax), [0.01, 0.01]);
  assert.equal(figures.tax, 0.02);
  assert.equal(figures.cgst, 0.01);
  assert.equal(figures.sgst, 0.01);
  assert.equal(figures.total, 0.22);
});
