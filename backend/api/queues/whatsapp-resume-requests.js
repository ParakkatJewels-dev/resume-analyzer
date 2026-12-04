const { QueueClient } = require('@vercel/queue');
const { handleQueuedPage } = require('../../services/bulkResumeRequests');

module.exports = new QueueClient().handleNodeCallback(handleQueuedPage);
