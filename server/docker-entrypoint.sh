#!/bin/sh
set -eu
npx prisma migrate deploy --schema=prisma/schema.prisma
exec npm start
