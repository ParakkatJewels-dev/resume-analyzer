const express = require('express');
const router = express.Router({ mergeParams: true });
const c = require('../controllers/videoInterviewController');
const { interviewLimiter, interviewIpLimiter } = require('../middleware/rateLimit');

router.use('/:token', interviewIpLimiter, interviewLimiter, c.loadInterview);
router.get('/:token', c.getPublic);
router.post('/:token/start', c.start);
router.post('/:token/request-link', c.requestLink);
router.post('/:token/events', c.recordEvents);
router.post('/:token/questions/:index/prepare', c.prepareQuestion);
router.post('/:token/questions/:index/start', c.startQuestion);
router.post('/:token/questions/:index/replace', c.replaceQuestion);
router.post('/:token/questions/:index/upload', c.createUpload);
router.post('/:token/questions/:index/complete', c.completeQuestion);

module.exports = router;
