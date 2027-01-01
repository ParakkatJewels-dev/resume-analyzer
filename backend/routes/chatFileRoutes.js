const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/auth');
const { list, openUrl, attach, discard } = require('../controllers/chatFileController');

router.use(protect, authorize('Admin', 'Recruiter'));
router.get('/', list);
router.get('/:id/url', openUrl);
router.post('/:id/attach', attach);
router.delete('/:id', discard);

module.exports = router;
