{{/*
Named templates shared by every manifest. `include "ticketing.x" .` renders one of these.
*/}}

{{/* Base name for all resources. Kubernetes names max out at 63 chars (DNS label). */}}
{{- define "ticketing.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "ticketing.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
Labels on every object. The app.kubernetes.io/* set is the standard that Argo CD, Grafana and kubectl tooling understand.
*/}}
{{- define "ticketing.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" }}
app.kubernetes.io/part-of: ticketing
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/version: {{ include "ticketing.imageTag" . | quote }}
{{- end -}}

{{/*
Selector labels: a SUBSET of labels that never changes between releases.
Deployment/StatefulSet selectors are IMMUTABLE, so putting "version" here would break every upgrade.
Usage: include "ticketing.selectorLabels" (dict "ctx" . "component" "api")
*/}}
{{- define "ticketing.selectorLabels" -}}
app.kubernetes.io/name: {{ include "ticketing.name" .ctx }}
app.kubernetes.io/instance: {{ .ctx.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end -}}

{{- define "ticketing.imageTag" -}}
{{- default .Chart.AppVersion .Values.image.tag -}}
{{- end -}}

{{- define "ticketing.image" -}}
{{- printf "%s:%s" .Values.image.repository (include "ticketing.imageTag" .) -}}
{{- end -}}

{{- define "ticketing.apiVersion" -}}
{{- default (include "ticketing.imageTag" .) .Values.api.version -}}
{{- end -}}

{{/* Name of the Secret holding DB credentials: ours, or one the user manages. */}}
{{- define "ticketing.dbSecretName" -}}
{{- default (printf "%s-db" (include "ticketing.fullname" .)) .Values.postgres.auth.existingSecret -}}
{{- end -}}

{{/*
Pod Security Standards "restricted" container settings, identical for every container we run.
*/}}
{{- define "ticketing.containerSecurityContext" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities:
  drop: ["ALL"]
{{- end -}}
