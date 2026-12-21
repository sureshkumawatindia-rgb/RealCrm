const Job = require('../../models/Job');

// The jobs of a kind, once there are as many as expected. An event's listener queues its job
// without the request waiting for it, so on a busy computer the answer comes before the job is
// saved. After 10 s it returns what there is: the test's own expect then says what is missing.
async function queuedJobs(name, { count = 1, ...where } = {}) {
  const until = Date.now() + 10000;
  for (;;) {
    const jobs = await Job.find({ name, ...where }).lean();
    if (jobs.length >= count || Date.now() > until) return jobs;
    await new Promise((resolve) => { setTimeout(resolve, 25); });
  }
}

module.exports = { queuedJobs };
