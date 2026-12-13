#!/bin/bash
set -eu
cd "$(dirname "$0")"
exec /usr/bin/python3 scripts/iphone-development.py install
