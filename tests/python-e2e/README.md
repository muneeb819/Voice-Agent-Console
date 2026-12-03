# Python security and integration tests

These tests complement the existing speech-service suite with adversarial API and console black-box checks. They use isolated temporary data directories and the speech service's fake backend; they do not require model downloads or external services.

From the repository root (Python and Node.js are required):

```sh
npm ci
npm run build
python3 -m venv .venv
.venv/bin/pip install -r speech-service/requirements-test.txt
.venv/bin/python -m pytest tests/python-e2e -q
```

Run the service's existing tests separately with `(cd speech-service && ../.venv/bin/python -m pytest tests -q)`. Do not use real credentials: these tests set their own temporary credentials and data directories.

The tests launch local subprocesses and bind loopback ports. They are not a substitute for testing real speech models, deployment configuration, or a production penetration test.
