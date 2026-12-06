IMAGE   ?= ticketing-api
TAG     ?= 0.1.0
CLUSTER ?= ticketing

.PHONY: lock compose-up compose-down race cluster image load deploy-raw status forward-k8s race-k8s clean helm-lint helm-template ns helm-validate helm-up helm-test helm-down race-env

## --- Phase 1a: Docker Compose ---
lock:            ## generate app/package-lock.json (needed once, then commit it)
	cd app && npm install

compose-up:      ## build + run postgres, redis, migrations, api
	docker compose up --build -d
	docker compose ps

compose-down:
	docker compose down -v

race:            ## concurrency test against compose (localhost:3000)
	./scripts/race-test.sh

## --- Phase 1b: kind (raw manifests, superseded by Phase 2 Helm targets below) ---
cluster:         ## create the 3-node kind cluster
	kind create cluster --config kind/cluster.yaml

image:
	docker build -t $(IMAGE):$(TAG) app

load: image      ## copy the local image into the kind nodes (no registry needed)
	kind load docker-image $(IMAGE):$(TAG) --name $(CLUSTER)

deploy-raw: load ## apply the hand-written manifests
	kubectl apply -f k8s/raw/00-namespace.yaml
	kubectl apply -f k8s/raw/
	kubectl -n ticketing wait --for=condition=complete job/migrate --timeout=180s
	kubectl -n ticketing rollout status deploy/ticketing-api

status:
	kubectl -n ticketing get pods -o wide

race-k8s:        ## concurrency test against the cluster (NodePort -> localhost:8080)
	BASE_URL=http://localhost:8080 ./scripts/race-test.sh

clean:
	kind delete cluster --name $(CLUSTER)

## --- Phase 2: Helm (one chart, values per environment) ---
# Usage: make helm-up ENV=staging   (ENV = dev | staging | prod; each gets its own namespace)
CHART   := charts/ticketing
ENV     ?= dev
NS      := ticketing-$(ENV)
RELEASE := ticketing
VALUES  := -f environments/$(ENV)/values.yaml

helm-lint:       ## lint the chart with every environment's values
	@for e in dev staging prod; do helm lint $(CHART) -f environments/$$e/values.yaml --quiet || exit 1; done && echo "lint OK: dev staging prod"

helm-template:   ## print the rendered manifests for ENV
	helm template $(RELEASE) $(CHART) -n $(NS) $(VALUES)

ns:              ## create ENV's namespace with Pod Security "restricted" (helm --create-namespace can't add labels)
	kubectl create namespace $(NS) --dry-run=client -o yaml | kubectl apply -f -
	kubectl label namespace $(NS) --overwrite \
	  pod-security.kubernetes.io/enforce=restricted \
	  pod-security.kubernetes.io/warn=restricted \
	  pod-security.kubernetes.io/audit=restricted

helm-validate: ns ## server-side dry run: real API schemas + PSS admission; any warning fails the build
	helm template $(RELEASE) $(CHART) -n $(NS) $(VALUES) | kubectl apply -n $(NS) --dry-run=server --warnings-as-errors -f - >/dev/null && echo "validate OK: $(ENV)"

helm-up: load ns ## install or upgrade ENV and wait for pods AND the migration Job
	helm upgrade --install $(RELEASE) $(CHART) -n $(NS) $(VALUES) --wait --wait-for-jobs --timeout 5m

helm-test:       ## run the chart's smoke-test pod
	helm test $(RELEASE) -n $(NS) --logs

helm-down:       ## uninstall ENV (the Postgres PVC is kept on purpose; delete it by hand if you want the data gone)
	helm uninstall $(RELEASE) -n $(NS)

race-env:        ## race test against ENV (dev via NodePort, others via a temporary port-forward)
ifeq ($(ENV),dev)
	BASE_URL=http://localhost:8080 ./scripts/race-test.sh
else
	@kubectl -n $(NS) port-forward svc/$(RELEASE)-api 18080:80 >/dev/null 2>&1 & pf=$$!; sleep 3; \
	BASE_URL=http://localhost:18080 ./scripts/race-test.sh; rc=$$?; kill $$pf; exit $$rc
endif
