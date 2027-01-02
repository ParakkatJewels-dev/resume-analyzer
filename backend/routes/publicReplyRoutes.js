const express = require('express');
const { publicReadLimiter, applyBurstLimiter } = require('../middleware/rateLimit');
const c = require('../controllers/candidateLinkController');

const router = express.Router();
router.get('/:token', publicReadLimiter, c.getPublic);
router.post('/:token', applyBurstLimiter, c.answer);

module.exports = router;
