# Security policy

PTZ Vision Proxy controls cameras and stores (encrypted) camera credentials, so security reports are welcome.

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Email
[contato@gfaller.dev](mailto:contato@gfaller.dev) with:

- what the problem is and what an attacker could do with it,
- the steps to reproduce it (version from the page footer or `GET /api/health`),
- any proposed fix, if you have one.

You should get an answer within a few days. Once a fix is released, you are welcome to be credited in the release notes.

## Supported versions

Only the latest release receives security fixes.

## Deployment reminders

- The web interface (port 8080) and the Frigate proxy ports (2000–2009) are meant for your **local network only**.
  Do not expose them to the internet; use a VPN if you need remote access.
- Keep `.env` private (`chmod 600`). `MASTER_ENCRYPTION_KEY` decrypts the camera passwords stored in the database.
- The proxy does not add or remove authentication: the camera itself still checks the ONVIF credentials Frigate sends.
