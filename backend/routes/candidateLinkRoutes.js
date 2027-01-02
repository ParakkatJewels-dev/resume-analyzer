const express = require('express');
const { protect, authorize } = require('../middleware/auth');
const c = require('../controllers/candidateLinkController');

const router = express.Router();
router.use(protect, authorize('Admin', 'Recruiter'));
router.get('/', c.list);
router.post('/', c.create);
router.delete('/:id', c.cancel);

module.exports = router;
