const express = require('express');
const router = express.Router();
const c = require('../controllers/videoInterviewController');
const { protect, authorize } = require('../middleware/auth');

const manage = authorize('Admin', 'Recruiter');

router.use(protect);
router.get('/', c.list);
router.post('/', manage, c.create);
router.post('/invite-top', manage, c.createTop);
router.get('/:id', c.get);
router.get('/:id/link', manage, c.getLink);
router.post('/:id/resend', manage, c.resend);
router.post('/:id/rescore', manage, c.rescore);
router.delete('/:id', manage, c.remove);

module.exports = router;
