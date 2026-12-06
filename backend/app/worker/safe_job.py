"""The RQ job class the worker runs with (docs/AUDIT.md N2).

A plain RQ worker imports and calls whatever function name a queued job carries ("os.system" included), so anyone
who can write to Redis could run code in the worker. Redis is reachable only on the internal Docker network, but this
class makes the worker refuse every job that is not one of the functions defined in `app.worker.jobs`.

Started by the worker image:  rq worker civicpulse --job-class app.worker.safe_job.SafeJob ...
"""
from __future__ import annotations

import inspect

from rq.job import Job

PREFIX = "app.worker.jobs."


def job_function(name: str):
    """The function in app.worker.jobs called `name`, or None if there is no such job. Only plain public functions
    defined in that module count: not its imports (SessionLocal, pipeline, ...), not private helpers."""
    from app.worker import jobs

    if not isinstance(name, str) or not name.isidentifier() or name.startswith("_"):
        return None
    fn = getattr(jobs, name, None)
    if not inspect.isfunction(fn) or fn.__module__ != jobs.__name__:
        return None
    return fn


class SafeJob(Job):
    @property
    def func(self):
        name = self.func_name
        fn = job_function(name[len(PREFIX):]) if isinstance(name, str) and name.startswith(PREFIX) else None
        if fn is None or self.instance is not None:
            raise PermissionError(f"refused job function {name!r}: only app.worker.jobs functions may run")
        return fn
