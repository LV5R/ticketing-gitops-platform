# Phase 2: Helm chart with dev / staging / prod values

**Goal:** turn the hand-written `k8s/raw/` manifests into one Helm chart, deploy it three times (one namespace per environment) on the same kind cluster, and learn what Helm actually does on install, upgrade and rollback.

Nothing about the app's behaviour changed. Every probe, security setting and drain value comes from `k8s/raw/`; the chart only parameterizes them.

---

## 1. Run it

```bash
make helm-lint                    # lint with every env's values
make helm-template ENV=prod       # see exactly what Helm will send to the API server
make helm-validate ENV=staging    # server-side dry run: real schemas + Pod Security admission
make helm-up ENV=staging          # build + kind load + install/upgrade, waits for pods AND the migration Job
make helm-test ENV=staging        # smoke-test pod: /readyz, /version, /api/events
make race-env ENV=staging         # double-booking race test through a temporary port-forward
helm history ticketing -n ticketing-staging
```

`ENV` is `dev`, `staging` or `prod`. Each lives in namespace `ticketing-<env>`. Only dev gets NodePort 30080 (= `localhost:8080`); the others are reached with `kubectl port-forward`.

### Layout

```
charts/ticketing/
  Chart.yaml              version = chart version, appVersion = default image tag
  values.yaml             defaults (copied from k8s/raw)
  values.schema.json      type-checks values before anything reaches the cluster
  templates/              _helpers.tpl, api-*, postgres, redis, migrate-job, secret, NOTES.txt, tests/
environments/<env>/values.yaml   ONLY what differs per environment
```

| | dev | staging | prod |
|---|---|---|---|
| API replicas | 1 | 2 | 3 |
| PDB minAvailable | off | 1 | 2 |
| Service | NodePort 30080 | ClusterIP | ClusterIP |
| Postgres | 1Gi, 256Mi | 1Gi, 256Mi | 5Gi, 512Mi |

### Checkpoint: experiments we ran, and what actually happened

| Experiment | Command | Observed |
|---|---|---|
| Schema catches typos | `helm template t charts/ticketing --set api.replica=3` | `additional properties 'replica' not allowed` |
| Schema catches bad ranges | `--set api.faults.errorRate=3` | `maximum: got 3, want 1` |
| PDB guard | `--set api.replicas=1` (PDB on, minAvailable 1) | chart refuses to render, explains why |
| Validator catches insecure pods | rendered output with `drop: []` piped to `kubectl apply --dry-run=server --warnings-as-errors` | 3 PodSecurity violations, exit 1 |
| `--set` float trap | `helm upgrade ... --set api.faults.errorRate=0.3` | `got string, want number`; upgrade blocked, rev 1 untouched |
| Bad release + manual rollback | `--set-json 'api.faults.errorRate=0.3'`, 40 requests, then `helm rollback ticketing 1` | rev 2: 14/40 were 500. Rollback took 6s. rev 3: 40/40 were 200 |
| Rollback prunes resources | `kubectl get jobs` after the rollback | `migrate-2` ran and completed, then was deleted by the rollback |

---

## 2. Design decisions, framed as interview questions

### Q: "Helm or Kustomize? Why?"

- **Kustomize** patches plain YAML (base + overlays). No templating language, built into `kubectl`. Great when environments differ by a few fields.
- **Helm** templates YAML with Go templates and adds *releases*: a versioned history of what was installed (`helm history`), `helm rollback`, hooks, tests, packaging and a values schema.
- We chose Helm because we want a schema, a test hook, and conditional components (`postgres.enabled=false` for RDS on EKS) without copy-pasting YAML. Argo CD supports both natively. Many teams combine them (Helm for third-party charts, Kustomize for their own apps). Being able to argue both sides is the point.

### Q: "Walk me through what happens on `helm upgrade --install`."

1. Merge values: chart `values.yaml` → each `-f` file in order → `--set` / `--set-json` (last wins).
2. Validate the merged values against `values.schema.json`. Fail here = nothing touches the cluster.
3. Render templates into manifests.
4. Apply them. Helm 4 uses **server-side apply** by default, and deletes resources that were in the previous revision but not this one.
5. Store the rendered manifest + values as revision N in a Secret (`kubectl get secrets -l owner=helm`).
6. With `--wait`: wait until resources are ready (Helm 4's default watcher uses kstatus, the same readiness logic Argo CD uses). With `--wait-for-jobs`: also wait for Jobs to complete.

**Helm 4 vs Helm 3** (tutorials still show Helm 3): `--atomic` is now `--rollback-on-failure`, `--wait` uses the kstatus watcher, and server-side apply is the default.

### Q: "What does `helm rollback` actually do?"

It **re-applies the stored manifest of the old revision** as a new revision (rollback to 1 creates revision 3). It does *not* re-render the chart. We saw the consequence: revision 1's manifest names the Job `ticketing-migrate-1`, so the `migrate-2` Job from revision 2 was pruned.

**And it never rolls back your database.** If `migrate-2` had added a column, it would still be there. That's why migrations must be *expand/contract* (backward compatible), as covered in `docs/01`.

### Q: "Why is the migration Job named with the release revision?"

A Job's pod template is **immutable**. With a fixed name, the second `helm upgrade` that changes the image fails with `field is immutable`. A new name per revision means a new Job per release.

**Why not a Helm `pre-install` hook?** Hooks run *before* the chart's normal resources, so on first install Postgres wouldn't exist yet. On first install we also saw the migration Job fail a few times with `getaddrinfo EAI_AGAIN` (Postgres was still pulling its image; a headless Service with no ready pods returns no DNS records) and then succeed thanks to `backoffLimit`. In Phase 3, Argo CD **sync waves** order this properly: Postgres → migrate → API.

**Argo CD caveat to remember:** Argo renders charts with `helm template`, where `.Release.Revision` is always `1`. The revision-in-name trick stops working there, so Phase 3 switches to an Argo hook with `hook-delete-policy: BeforeHookCreation`.

### Q: "Why do the selector labels differ from the normal labels?"

`spec.selector` on Deployments and StatefulSets is **immutable**. If it contained `app.kubernetes.io/version`, every release would fail. So selectors use only `name`, `instance` and `component`, which never change. `version` goes on the pod (`app.kubernetes.io/version`) so you can still filter by it.

### Q: "You changed the DB password in the Secret. Why didn't the pods pick it up?"

Env vars from a Secret are read **once, at container start**. The chart puts `checksum/secret: <sha256 of secret.yaml>` on the pod template. When the Secret changes, the hash changes, the pod template changes, and the Deployment does a normal rolling restart.

### Q: "Why does the HPA template remove `replicas` from the Deployment?"

If the Deployment says `replicas: 2` and the HPA has scaled to 6, every `helm upgrade` (and in Phase 3, every Argo CD sync) resets it to 2, and the HPA scales it back up. With `hpa.enabled: true` the chart leaves `replicas` out, so the HPA owns the count.

### Q: "What does a PodDisruptionBudget protect against, and what doesn't it?"

It limits **voluntary** disruptions: `kubectl drain`, cluster-autoscaler scale-down, node upgrades. It does **not** protect against crashes or a node dying. Prod has `minAvailable: 2` of 3 replicas, so `ALLOWED DISRUPTIONS = 1`: a drain evicts one pod at a time.

The trap is `minAvailable` ≥ replicas. Then `ALLOWED DISRUPTIONS = 0` and `kubectl drain` hangs forever, which blocks node upgrades. Dev (1 replica) disables the PDB, and the chart `fail`s if you configure that trap.

### Q: "How do you enforce pod security, and how do you catch violations in CI?"

Each namespace is labelled `pod-security.kubernetes.io/enforce=restricted` (plus `warn` and `audit`).

- **`enforce` only applies to Pods.** A Deployment with an insecure template is accepted, and then its ReplicaSet can't create pods. Nothing fails visibly until you run `kubectl describe rs`.
- The **`warn` label** makes the API server warn about the Deployment itself. `kubectl apply --dry-run=server --warnings-as-errors` turns that warning into exit code 1. That's `make helm-validate`, a CI gate.
- The namespace is created by the Makefile, not the chart. `helm --create-namespace` can't set labels, and charts that own their namespace are an anti-pattern because uninstalling the release deletes everything in the namespace. In Phase 3, Argo CD's `managedNamespaceMetadata` does this.

### Q: "Any Helm gotchas you hit?"

Three real ones from this phase:

1. **`--set` leaves decimals as strings.** `--set api.faults.errorRate=0.3` passes the *string* `"0.3"`. The schema rejected it. Use `--set-json`, or better, a values file in Git.
2. **`helm uninstall` keeps StatefulSet PVCs** (`volumeClaimTemplates`), on purpose, so data survives. Reinstalling reuses the old data. Delete PVCs explicitly if you want a clean slate.
3. **Don't use `lookup` or `randAlphaNum` for secrets** if Argo CD will render the chart. `helm template` can't call the cluster, and a random value changes on every render, so Argo shows the app as permanently OutOfSync.

### Q: "How would prod on EKS differ from this?"

`environments/prod/values.yaml` would set `postgres.enabled: false` + `postgres.auth.existingSecret` (RDS Multi-AZ, credentials from AWS Secrets Manager through External Secrets Operator), and `image.repository` to ECR/GHCR with `pullPolicy: IfNotPresent` and an immutable tag (or digest). Phase 1's node-drain experiment showed why RDS matters: a self-hosted Postgres PV is pinned to a node (local-path) or an AZ (EBS), so "multi-AZ EKS" doesn't make the database multi-AZ.

---

## 3. Commands to know cold

```bash
helm template <rel> <chart> -f vals.yaml            # render locally, no cluster
helm upgrade --install <rel> <chart> -n <ns> -f vals.yaml --wait --wait-for-jobs
helm list -A                                        # every release in every namespace
helm history <rel> -n <ns>                          # revisions
helm get values <rel> -n <ns> [--revision N]        # values used for a revision
helm get manifest <rel> -n <ns>                     # what was actually applied
helm rollback <rel> <rev> -n <ns> --wait
helm test <rel> -n <ns> --logs
diff <(make -s helm-template ENV=staging) <(make -s helm-template ENV=prod)   # see what the env files change
```

## 4. Done when

- [x] `make helm-lint` and `make helm-validate` pass for every env
- [x] staging and prod installed; `helm test` and `make race-env` pass in both
- [x] Upgrade to a bad release, then `helm rollback`, with `helm history` showing 3 revisions
- [x] dev installed on NodePort 30080 (localhost:8080); `helm test` and `make race-env ENV=dev` pass
- [ ] You can explain every row of the checkpoint table without notes

**Next: Phase 3, Argo CD.** Push the repo to GitHub, install Argo CD, and replace `make helm-up` with an app-of-apps: one root Application that creates one Application per environment. Then delete a Deployment by hand and watch self-heal put it back.
