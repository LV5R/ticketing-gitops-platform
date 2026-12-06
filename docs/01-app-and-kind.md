# Phase 1: The app and a local cluster

**Goal:** a ticket-booking API that is *correct under concurrency* and *well behaved in Kubernetes*, running first in Docker Compose and then on a 3-node kind cluster.

Every later phase (Helm, Argo CD, canary, HPA, chaos) depends on decisions made here. The metrics feed the canary analysis, the graceful shutdown makes rollouts lossless, and the Redis fallback is what your Redis-outage chaos test will prove.

---

## 1. Run it (do this yourself; type the commands, don't paste blindly)

Prereqs: Docker, Node 22, `kind`, `kubectl`.

```bash
# 1a. Compose
make lock          # creates app/package-lock.json, commit it
make compose-up
curl localhost:3000/readyz
curl localhost:3000/api/events
curl localhost:3000/api/events/1/seats | head -c 300
make race          # 50 concurrent requests for one seat -> expect 1x201, 49x409
curl -s localhost:3000/metrics | grep bookings_total

# 1b. kind
make compose-down
make cluster
make deploy-raw
make status        # api pods should be on DIFFERENT worker nodes
make race-k8s
```

### Checkpoint: break things on purpose and explain what you see

| Experiment | Command | What should happen, and why |
|---|---|---|
| Redis outage | `docker compose stop redis`, then `make race` | Still exactly one 201. `redis_fallback_total` goes up. Postgres is the guarantee. |
| Postgres outage | `docker compose stop postgres`, then `curl -i localhost:3000/readyz` and `/healthz` | readyz: 503, healthz: 200. Kubernetes would stop routing to the pod but **not** restart it. |
| Bad release | `kubectl -n ticketing set env deploy/ticketing-api FAULT_ERROR_RATE=0.3`, then hit `/api/events` 20 times | About 30% 500s while `/healthz` stays green. That's why probes alone can't catch bad releases, and why we need metric-based canary analysis in Phase 6. Undo with `FAULT_ERROR_RATE=0`. |
| Graceful shutdown | `kubectl -n ticketing logs -f deploy/ticketing-api` in one terminal, `kubectl -n ticketing rollout restart deploy/ticketing-api` in another | Logs show `shutdown started`, about 5s later `shutdown complete`. With `maxUnavailable: 0` there's no failed request during the restart. |
| Node drain | `kubectl drain ticketing-worker --ignore-daemonsets --delete-emptydir-data` | API pods reschedule. Postgres may get stuck Pending: its PVC lives on that node (local-path storage). That's a real lesson, and a postmortem idea for Phase 7. `kubectl uncordon ticketing-worker` afterwards. |

---

## 2. Design decisions, each framed as an interview question

### Q: "How do you prevent double-booking?"

Two layers, and you must be clear about which one is the *guarantee*:

1. **Redis hold (optimisation).** `SET hold:{event}:{seat} {user} NX PX 120000`. `NX` means "only set if the key doesn't exist", which is atomic in Redis. Losers get a 409 without touching Postgres, so the DB is protected during a flash sale.
2. **Postgres `UNIQUE (seat_id)` (guarantee).** Even if Redis is down, or loses keys after a restart, two concurrent `INSERT`s for the same seat cannot both commit. The second gets error `23505 unique_violation`, which we map to 409.

**Follow-up you'll get: "Why not just a Redis lock?"** Redis replication is asynchronous. If the primary fails over before replicating your key, a second client can acquire the same "lock". This is the well-known critique of Redlock (Martin Kleppmann). Locks in Redis are fine for *efficiency* but not for *correctness*. Correctness belongs in the database's constraints.

**Follow-up: "Why not `SELECT ... FOR UPDATE`?"** It works, but it needs a transaction, holds a row lock across round trips, and serialises everyone on hot seats. A unique constraint is a single statement, and the DB resolves the race at commit time.

**Be honest about the resume line "zero double-bookings":** with a unique constraint, double-bookings are impossible *by construction*. What your k6 test really proves is that under load the app **correctly converts conflicts into 409s and never returns 500s**, and that throughput holds while it does. Say it that way and you'll sound senior.

### Q: "What's the difference between liveness, readiness and startup probes?"

- **Liveness**: is the process wedged? If it fails, kubelet **restarts** the container. Ours checks nothing external. If it checked Postgres, a 10-second DB blip would restart *every* pod at once: a self-inflicted outage.
- **Readiness**: should this pod get traffic? If it fails, the pod is **removed from Service endpoints** but not restarted. Ours checks Postgres and our shutdown flag.
- **Startup**: holds off liveness until the app has started, so slow starts aren't killed.

### Q: "How do you make deployments zero-downtime?"

Four pieces work together:

1. `maxUnavailable: 0, maxSurge: 1`: a new pod must be Ready before an old one is removed.
2. Readiness probe: "Ready" means it can really serve, because it checks the DB.
3. **Graceful shutdown with a drain delay.** When a pod is deleted, Kubernetes sends SIGTERM *and* removes the pod from endpoints **at the same time**. kube-proxy and gateways take a few seconds to notice, so traffic keeps arriving after SIGTERM. Our app fails readiness, keeps serving for `DRAIN_DELAY_MS`, then closes and finishes in-flight requests. (A `preStop: sleep 5` hook is the other common way to do this.)
4. `terminationGracePeriodSeconds` (30s) larger than drain plus in-flight time, otherwise SIGKILL cuts requests off.

Also: the Dockerfile uses the exec form `CMD ["node", ...]`, so node is PID 1 and actually *receives* SIGTERM. With `CMD node src/server.js` (shell form), `/bin/sh` is PID 1 and may not forward the signal, so the pod hangs for 30s and is then killed.

### Q: "Why run migrations as a Job instead of on app startup?"

With 5 replicas starting together, 5 processes would race to migrate. A Job runs once, and if it fails (non-zero exit) the deploy stops *before* new code runs against an old schema. In Phase 3 it becomes an **Argo CD PreSync hook**. The `pg_advisory_lock` is belt-and-braces in case two runs overlap.

**Follow-up: "How do you roll back if a migration is involved?"** Use *expand/contract* migrations. First add new columns or tables in a backward-compatible way (old code still works), deploy the new code, and only drop old columns in a later release. Then rolling back the *app* never needs a schema rollback. This matters a lot for canaries, because during a canary the old and new versions run against the same DB at the same time.

### Q: "What metrics do you expose, and why those?"

The **RED** method for request-driven services: **R**ate (`http_requests_total`), **E**rrors (same counter, `status_code=~"5.."`), **D**uration (`http_request_duration_seconds` histogram). Plus the business metric `bookings_total{result}`, and `redis_fallback_total` to see degradation.

- **Why a histogram and not a summary?** Histograms can be aggregated across pods, so `histogram_quantile(0.95, sum by (le) (rate(..._bucket[5m])))` gives the fleet-wide p95. A summary computes quantiles inside each pod, and percentiles from different pods **can't be averaged**.
- **Why `route` = template?** If you label with the raw URL, every event ID becomes a new time series. That's a *cardinality explosion*, the most common way people take down Prometheus.
- **Why the `version` label?** In Phase 6, Argo Rollouts' AnalysisTemplate will query error rate and p95 for the *canary* only.

### Q: "Walk me through your container security."

- Multi-stage build: no npm cache or build tooling in the runtime image, so less attack surface and a smaller image.
- `USER 1000:1000` (numeric). `runAsNonRoot: true` can only verify a numeric UID. With `USER node`, kubelet refuses to start the pod.
- `readOnlyRootFilesystem: true`, `allowPrivilegeEscalation: false`, `capabilities: drop: [ALL]`, `seccompProfile: RuntimeDefault`. Those are exactly the **Pod Security Standards "restricted"** profile, which the namespace enforces through its label.
- This is the base for **Project 2**: Kyverno will *require* these settings cluster-wide.

### Q: "Why no CPU limit?"

A CPU limit means CFS throttling: the container gets paused for the rest of each 100ms period once it uses its quota, even if the node is idle. That shows up as p95 latency spikes. Many teams set **CPU requests (for scheduling and HPA) and memory limits (because memory isn't compressible, so exceeding it means OOMKill)**, with no CPU limit. It's a debated topic. Know both sides: limits give predictability and noisy-neighbour protection; no limits use idle CPU and avoid throttling.

### Q: "Why a StatefulSet for Postgres?"

Stable network identity (`postgres-0`) and a PVC per replica that stays bound to that identity across rescheduling. **But be ready to say:** in production on AWS you'd use **RDS** (managed backups, Multi-AZ failover, patching) rather than self-hosting Postgres in Kubernetes. Running it in-cluster here keeps the project self-contained and cheap.

### Q: "Why does the pool size matter when you autoscale?"

Total DB connections = `PG_POOL_MAX × replicas`. If HPA scales to 10 pods × 10 connections = 100, which is Postgres's default `max_connections`, new pods fail readiness. In Phase 5 you'll tune this together with HPA `maxReplicas` (or add PgBouncer). It's a great "thing I found during load testing" story, *if* it actually happens to you.

---

## 3. Commands to know cold

```bash
kubectl get pods -o wide                     # which node is each pod on?
kubectl describe pod <p>                     # Events section: why Pending / CrashLoopBackOff
kubectl logs <p> --previous                  # logs of the crashed container
kubectl get endpointslices -n ticketing      # which pod IPs the Service routes to (readiness!)
kubectl rollout status|history|undo deploy/ticketing-api
kubectl exec -it postgres-0 -n ticketing -- psql -U ticketing -c "select count(*) from bookings;"
```

## 4. Done when

- [ ] `make race` and `make race-k8s` both PASS
- [ ] You did every experiment in the checkpoint table and can explain each result without notes
- [ ] You can draw this on a whiteboard: client → NodePort Service → 2 API pods (on different nodes) → Postgres StatefulSet + Redis
- [ ] Code is pushed to GitHub (`package-lock.json` committed)

**Next: Phase 2, Helm charts.** We'll turn `k8s/raw/` into a chart with per-environment values (dev, staging, prod), and you'll learn what `helm template` renders and why.
