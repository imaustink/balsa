# k3s-patroni

The in-cluster half of the [k3s + Patroni module](../../modules/k3s-patroni/README.md),
for clusters whose k3s servers keep their state in an external PostgreSQL run
by Patroni on dedicated hosts. **Off by default**; turn it on only if you set
up the datastore with that module (or the same way).

| App | What | Defaults |
|---|---|---|
| `postgres-gateway` | HAProxy in namespace `postgres`, Service `postgres`: port 5432 is always the current primary, 5433 the standbys (round robin). It asks each member's Patroni REST API which role it has, so a failover needs no change here. | [`gateway/values.yaml`](gateway/values.yaml) |
| `ext-postgres-operator` | [movetokube/postgres-operator](https://github.com/movetokube/postgres-operator): `Postgres` and `PostgresUser` resources create databases and credentials on the Patroni cluster, RDS-style, through the gateway. | [`values/ext-postgres-operator.yaml`](values/ext-postgres-operator.yaml) |

k3s itself doesn't use the gateway: its datastore endpoint lists the db hosts
directly and asks for a writable one (`target_session_attrs=read-write`).

## Settings

```yaml
components:
  k3s-patroni:
    enabled: true
    apps:
      postgres-gateway:
        values:
          members:                       # required: the db hosts
            - { name: db-a, address: 192.0.2.11 }
            - { name: db-b, address: 192.0.2.12 }
            - { name: db-c, address: 192.0.2.13 }
          # postgresPort: 5432, patroniPort: 8008, replicas: 2, image, resources
```

ext-postgres-operator logs in as the admin role the module's `postgres_ha`
role creates (`k8s_dbadmin`, when you pass `operator_password`). Store the same
credentials in your secret store at `postgres/operator` (properties
`username`, `password`), or point `externalSecret.remoteKey` elsewhere. The
store is the cluster config's `secretStore`.

## Using it from an app

```yaml
apiVersion: db.movetokube.com/v1alpha1
kind: Postgres
metadata: { name: myapp, namespace: myapp }
spec:
  database: myapp
---
apiVersion: db.movetokube.com/v1alpha1
kind: PostgresUser
metadata: { name: myapp, namespace: myapp }
spec:
  role: myapp
  database: myapp
  secretName: myapp-db       # gets POSTGRES_URL and friends
  privileges: OWNER
```

## Things to know

- **App databases created this way are not backed up** by the module's
  nightly dump, which covers only the k3s database (and the roles). They live
  on the same hosts with only the streaming standbys to protect them. For data
  you care about, prefer a CloudNativePG cluster (the cloudnative-pg
  component), which backs up to object storage, or extend the backup.
- The operator runs in plain mode (`cloud_provider: ""`). Its AWS mode grants
  the admin to itself when deleting, which PostgreSQL 16+ refuses: a
  `Postgres` resource could never be deleted.
- After changing the operator's values, restart its pod: it reads its config
  through `envFrom`, which a running pod doesn't pick up.
- To roll the gateway pods after a config change (new members), change
  `podAnnotations`.
