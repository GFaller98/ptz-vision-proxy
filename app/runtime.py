"""Process-wide singletons shared by the web API and the ONVIF proxies."""

from app.control.jobs import JobManager
from app.control.service import AlignmentService
from app.core.credentials import CredentialService
from app.proxy.passthrough import ProxyManager

credentials = CredentialService()
jobs = JobManager()
alignment = AlignmentService(credentials, jobs)
proxies = ProxyManager(alignment, jobs, credentials)
