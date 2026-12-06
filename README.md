# Ticketing GitOps Platform

Kubernetes GitOps platform with progressive delivery: Terraform (AWS EKS), Helm, Argo CD, Argo Rollouts, Prometheus/Grafana, k6, Chaos Mesh.

The workload is a ticket-booking API (Node.js, PostgreSQL, Redis) that guarantees no double-booking under concurrent load.

## Roadmap

| Phase | What | Status |
|---|---|---|
| 1 | App + Docker Compose + kind cluster (raw manifests) | ✅ done, all 5 experiments run, [notes](docs/01-app-and-kind.md) |
| 2 | Helm chart with dev/staging/prod values | ✅ dev + staging + prod verified, [notes](docs/02-helm.md) |
| 3 | Argo CD app-of-apps, self-heal (drift revert), PreSync migration hook | ⬜ |
| 4 | kube-prometheus-stack, ServiceMonitor, Grafana dashboard, SLOs | ⬜ |
| 5 | k6 load tests + HPA tuning | ⬜ |
| 6 | Argo Rollouts canary + Gateway API traffic split + AnalysisTemplate | ⬜ |
| 7 | Chaos Mesh experiments + postmortems | ⬜ |
| 8 | Terraform: VPC + EKS, S3 state, GitHub Actions OIDC; measure; `terraform destroy` | ⬜ |

## Measurements log (fill in ONLY with numbers you actually measured)

| Metric | Value | How measured | Date |
|---|---|---|---|
| Rollback time for bad canary | | Rollout events timestamps | |
| % traffic exposed to bad canary | | canary weight at abort | |
| k6 concurrent users | | k6 summary | |
| HPA pods min → max | | `kubectl get hpa -w` | |
| p95 under load | | k6 + Prometheus | |
| Booking 5xx under load | | k6 checks | |

## Quick start

```bash
make lock && make compose-up && make race     # Docker Compose
make cluster && make deploy-raw && make race-k8s   # kind, raw manifests (Phase 1)
make helm-up ENV=staging && make helm-test ENV=staging && make race-env ENV=staging   # Helm (Phase 2)
```

## Layout

```
app/            Node.js API, Dockerfile, SQL migrations
k8s/raw/        hand-written manifests (Phase 1 only; superseded by charts/)
charts/         Helm chart (Phase 2+)
environments/   per-environment values: dev, staging, prod
kind/           local cluster config
scripts/        race test (later: k6, chaos)
docs/           per-phase notes + interview Q&A
```
