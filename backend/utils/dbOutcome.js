// A database error with a code means the statement was refused and undone. Without
// one, or with a connection error, it may still have gone through.
const isUnknown = (err) => !err?.code || /^(08|57P|40003)/.test(err.code);

const failedDelete = (err, what) => (isUnknown(err)
  ? `The connection failed, so it is unknown whether ${what} was deleted. Refresh and check before trying again.`
  : `Nothing was deleted: ${what} could not be removed. Please try again.`);

module.exports = { isUnknown, failedDelete };
