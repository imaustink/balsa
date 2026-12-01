# cloudnative-pg

[CloudNativePG](https://cloudnative-pg.io) runs Postgres clusters for apps
(`postgresql.cnpg.io/v1` `Cluster`), and the
[Barman Cloud plugin](https://github.com/cloudnative-pg/plugin-barman-cloud)
backs them up (base backups and WAL) to S3.

| App | What | Settings |
| --- | --- | --- |
| `cloudnative-pg` | The operator and its CRDs | [`values/cloudnative-pg.yaml`](values/cloudnative-pg.yaml); yours in `<config.path>/cloudnative-pg/values.yaml` |
| `barman-cloud-plugin` | The backup plugin (`barmancloud.cnpg.io` `ObjectStore`) | chart defaults; yours in `<config.path>/barman-cloud-plugin/values.yaml` |

The operator runs **2 pods** on different nodes (leader election picks the
one that reconciles): it also serves the admission webhooks for `Cluster`,
`Backup` and friends, which the API server refuses while they're unreachable.

Both apps have `prune: false`: the charts own the CRDs, and deleting a CRD
deletes every Cluster.

## Using it

An app declares a `Cluster` with a backup `ObjectStore` pointing at
`s3://<backups.s3.bucket>/cnpg/<cluster>` (endpoint `backups.s3.endpoint`),
with credentials from the secret store. Three instances on separate nodes give
failover; on Longhorn, use a 1-replica StorageClass for their volumes (see the
longhorn README).

## Operating it

- The operator upgrades the instance manager in place
  (`ENABLE_INSTANCE_MANAGER_INPLACE_UPDATES`), so operator upgrades don't
  restart every Postgres pod.
- **"Healthy" isn't proof.** A standby can sit on an old timeline, not
  streaming, while the Cluster reports healthy. Check replication
  (`kubectl cnpg status <cluster>`, or alert on
  `cnpg_pg_replication_streaming`).
- Test restores: a backup you haven't restored from isn't a backup.
