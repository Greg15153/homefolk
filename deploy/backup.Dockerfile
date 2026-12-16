FROM postgres:17-alpine

COPY deploy/backup-entrypoint.sh /usr/local/bin/backup-entrypoint.sh
COPY deploy/backup.sh /usr/local/bin/backup.sh
RUN chmod 0755 /usr/local/bin/backup-entrypoint.sh /usr/local/bin/backup.sh

USER root
ENTRYPOINT ["/usr/local/bin/backup-entrypoint.sh"]
