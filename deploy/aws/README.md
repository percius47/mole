# Deploy Mole on AWS

Self-host Mole so `prod`, `staging`, and `dev` agents continuously export OTLP traces into **your** VPC.

## Quick path — Docker on any host

```bash
# From the repo root
export MOLE_API_KEY="replace-me-with-a-long-random-token"
export MOLE_RETENTION_DAYS=14

docker compose up -d --build

curl -fsS http://127.0.0.1:4318/healthz
```

Or without Compose:

```bash
docker build -t mole:local .
docker run -d --name mole \
  -p 4318:4318 \
  -e MOLE_HOST=0.0.0.0 \
  -e MOLE_API_KEY="your-bearer-token" \
  -e MOLE_RETENTION_DAYS="14" \
  -e MOLE_DB_PATH=/data/traces.db \
  -v mole-data:/data \
  mole:local
```

Optional HTTPS via Caddy:

```bash
MOLE_DOMAIN=mole.example.com docker compose --profile https up -d --build
```

Published image (when available): `ghcr.io/percius47/mole:latest`.

## EC2 via CloudFormation

Requirements: AWS CLI credentials, an EC2 key pair.

```bash
export AWS_REGION=us-east-1
export KEY_NAME=my-keypair
export MOLE_API_KEY="your-bearer-token"
export INSTANCE_TYPE=t3.small   # or t4g.small

chmod +x deploy/aws/deploy-ec2.sh
./deploy/aws/deploy-ec2.sh
```

Equivalent one-liner:

```bash
aws cloudformation deploy \
  --template-file deploy/aws/cloudformation-ec2.yaml \
  --stack-name mole-prod \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides \
    KeyName=my-keypair \
    ApiKey=your-bearer-token \
    InstanceType=t3.small \
    RetentionDays=14
```

Verify:

```bash
curl -fsS "http://<PublicIp>:4318/healthz"
curl -fsS "http://<PublicIp>:4318/readyz"
```

## Point apps at Mole

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=http://<PublicIp>:4318
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer ${MOLE_API_KEY}"
export MOLE_ENVIRONMENT=prod   # or staging | dev
export OTEL_SERVICE_NAME=my-agent
```

Tag each deployment with `deployment.environment` / `MOLE_ENVIRONMENT` so the Mole dashboard environment pills (`All` / `prod` / `staging` / `dev`) separate traffic.

## Hardening notes

| Variable | Purpose |
|---|---|
| `MOLE_HOST` | Bind address (`0.0.0.0` in Docker/AWS, `127.0.0.1` locally) |
| `MOLE_PORT` | Default `4318` |
| `MOLE_DB_PATH` | Persistent SQLite path (mount an EBS/volume) |
| `MOLE_API_KEY` | Bearer / `x-mole-api-key` for `/v1/traces` and `/api/*` |
| `MOLE_RETENTION_DAYS` | Automatic pruning of old traces |
| `MOLE_CORS_ORIGIN` | CORS allowlist for remote UIs |

Local laptop mode leaves `MOLE_API_KEY` unset for zero-friction loopback access.
