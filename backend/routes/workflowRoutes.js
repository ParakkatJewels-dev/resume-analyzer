const express = require('express');
const { protect } = require('../middleware/auth');
const c = require('../controllers/workflowController');

const router = express.Router();
router.use(protect);
router.get('/', c.overview);
router.get('/:jobId', c.people);

module.exports = router;
