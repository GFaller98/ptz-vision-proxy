Sanitized ONVIF answers used by tests/test_catalog.py and tests/test_detect.py.

`<catalog-id>.device_info.xml` is a GetDeviceInformation answer. Make new ones with
`python -m app.camera.detect <ip> --user <user>`, which prints a sanitized copy (no serial number, MAC or IP
address). The Tapo file is built from public documentation, not captured from a camera; its catalog
fingerprint stays unverified until someone captures a real answer.
