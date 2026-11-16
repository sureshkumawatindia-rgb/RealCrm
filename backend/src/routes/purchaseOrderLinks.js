const express = require('express');
const purchaseOrders = require('../services/purchaseOrderService');
const { linkLimiter } = require('../middleware/rateLimit');
const { notFoundPage } = require('../views/quotationPage');

// The supplier's purchase order link (public, no sign-in; D158): /po/<signed id> gives the PDF.
// It cannot be framed and is kept out of search engines; a cancelled order shows CANCELLED across it.
const router = express.Router();
router.use(linkLimiter, (req, res, next) => {
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Cache-Control', 'no-store');
  next();
});

router.get('/:token', async (req, res) => {
  const found = await purchaseOrders.sharedPdf(req.params.token);
  if (!found) return res.status(404).type('html').send(notFoundPage('The purchase order may have been withdrawn.'));
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${found.fileName}"`);
  return res.send(found.buffer);
});

module.exports = router;
