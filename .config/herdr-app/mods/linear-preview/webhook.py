import argparse
import hmac
import json
import os
import re
import socket
import subprocess
import threading
import time
from contextlib import suppress
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs
from uuid import uuid4


HOST = "127.0.0.1"
PORT = 18762
MAX_BODY = 1024 * 1024
REQUEST_TIMEOUT = 3
MAX_PROJECTS = 1024
UNKNOWN_PROJECT = object()


def uuid_id(value):
    if isinstance(value, str) and re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", value, re.I):
        return value.lower()
    return None


def project_id(fields, missing=UNKNOWN_PROJECT):
    if "projectId" in fields:
        project = fields["projectId"]
    elif "project" in fields:
        project = fields["project"]
        if isinstance(project, dict):
            project = project.get("id", UNKNOWN_PROJECT)
    else:
        return missing
    return None if project is None else uuid_id(project) or UNKNOWN_PROJECT


def affected_projects(event):
    # Linear attachment events name the issue but omit its project.
    if event["type"] == "Attachment":
        return None
    current = project_id(event["data"])
    projects = {current}
    if event["action"] == "update":
        previous = event.get("updatedFrom")
        if not isinstance(previous, dict):
            return None
        projects.add(project_id(previous, current))
    if UNKNOWN_PROJECT in projects:
        return None
    projects.discard(None)
    return projects


class Receiver(ThreadingHTTPServer):
    def __init__(self, port, organization_id, signing_secret, wait_seconds):
        self.organization_id = organization_id
        self.signing_secret = signing_secret
        self.wait_seconds = wait_seconds
        self.workers = threading.BoundedSemaphore(16)
        self.pollers = threading.BoundedSemaphore(8)
        self.changed = threading.Condition()
        self.generation = uuid4().hex
        self.version = 0
        self.workspace_version = 0
        self.project_versions = {}
        super().__init__((HOST, port), Handler)

    def process_request(self, request, client_address):
        if not self.workers.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self.workers.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.workers.release()

    def handle_error(self, request, client_address):
        pass

    def invalidate(self, projects):
        if projects is not None and not projects:
            return
        with self.changed:
            self.version += 1
            if (
                projects is None
                or len(self.project_versions) + len(projects - self.project_versions.keys()) > MAX_PROJECTS
            ):
                self.workspace_version = self.version
                self.project_versions.clear()
            else:
                for project in projects:
                    self.project_versions[project] = self.version
            self.changed.notify_all()

    def watch(self, project, cursor):
        def current():
            version = max(self.workspace_version, self.project_versions.get(project, 0))
            return f"{self.generation}.{project}.{version}"

        with self.changed:
            self.changed.wait_for(lambda: current() != cursor, timeout=self.wait_seconds)
            return current()


class Handler(BaseHTTPRequestHandler):
    timeout = REQUEST_TIMEOUT

    def handle(self):
        # A socket timeout alone allows a slow stream to hold a worker indefinitely.
        self.read_deadline = threading.Timer(REQUEST_TIMEOUT, self.stop_reading)
        self.read_deadline.daemon = True
        self.read_deadline.start()
        try:
            super().handle()
        finally:
            self.read_deadline.cancel()

    def stop_reading(self):
        with suppress(OSError):
            self.connection.shutdown(socket.SHUT_RD)

    def log_message(self, format, *args):
        pass

    def send_error(self, code, message=None, explain=None):
        self.respond(code)

    def respond(self, code, body=b""):
        self.send_response_only(code)
        self.send_header("Connection", "close")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        if body:
            self.send_header("Content-Type", "application/json")
        self.end_headers()
        if body:
            self.wfile.write(body)

    def do_POST(self):
        if self.requestline.split()[1] != "/linear-webhook":
            return self.respond(404)
        lengths = self.headers.get_all("Content-Length", [])
        if "Transfer-Encoding" in self.headers or len(lengths) != 1:
            return self.respond(400)
        if not re.fullmatch(r"[0-9]{1,10}", lengths[0]):
            return self.respond(400)
        length = int(lengths[0])
        if not 0 < length <= MAX_BODY:
            return self.respond(413)
        if self.headers.get_content_type() != "application/json":
            return self.respond(415)
        signatures = self.headers.get_all("Linear-Signature", [])
        if len(signatures) != 1 or not re.fullmatch(r"[0-9a-f]{64}", signatures[0], re.I):
            return self.respond(401)
        body = self.rfile.read(length)
        self.read_deadline.cancel()
        if len(body) != length:
            return self.respond(400)
        expected = hmac.digest(self.server.signing_secret, body, "sha256")
        if not hmac.compare_digest(expected, bytes.fromhex(signatures[0])):
            return self.respond(401)
        try:
            event = json.loads(body.decode("utf-8"))
        except (ValueError, RecursionError):
            return self.respond(400)
        if not isinstance(event, dict):
            return self.respond(400)
        timestamp = event.get("webhookTimestamp")
        if type(timestamp) is not int or abs(int(time.time() * 1000) - timestamp) > 60_000:
            return self.respond(401)
        issue_change = event.get("type") in ("Issue", "Attachment")
        if issue_change or "organizationId" in event:
            if uuid_id(event.get("organizationId")) != self.server.organization_id:
                return self.respond(403)
        if issue_change and event.get("action") in ("create", "update", "remove"):
            if not isinstance(event.get("data"), dict):
                return self.respond(400)
            self.server.invalidate(affected_projects(event))
        return self.respond(200)

    def do_GET(self):
        path, _, query = self.requestline.split()[1].partition("?")
        if path != "/changes":
            return self.respond(404)
        if self.headers.get_all("Host") != [f"{HOST}:{self.server.server_port}"]:
            return self.respond(403)
        if len(query) > 512:
            return self.respond(400)
        try:
            fields = parse_qs(query, keep_blank_values=True, strict_parsing=True, max_num_fields=3)
        except ValueError:
            return self.respond(400)
        if fields.keys() - {"organization", "project", "cursor"} or any(len(values) != 1 for values in fields.values()):
            return self.respond(400)
        organization = uuid_id(fields.get("organization", [None])[0])
        project = uuid_id(fields.get("project", [None])[0])
        cursor = fields.get("cursor", [None])[0]
        if not (organization and project) or (cursor is not None and not 0 < len(cursor) <= 128):
            return self.respond(400)
        if organization != self.server.organization_id:
            return self.respond(403)
        self.read_deadline.cancel()
        if not self.server.pollers.acquire(blocking=False):
            return self.respond(503)
        try:
            cursor = self.server.watch(project, cursor)
        finally:
            self.server.pollers.release()
        self.respond(200, json.dumps({"cursor": cursor}).encode())


def valid_signing_secret(value):
    return isinstance(value, str) and bool(value) and value.isascii() and value.isprintable()


def make_server(organization_id, signing_secret, *, port=PORT, wait_seconds=18):
    organization_id = uuid_id(organization_id)
    if not organization_id or not valid_signing_secret(signing_secret):
        raise ValueError("Invalid webhook credentials.")
    return Receiver(port, organization_id, signing_secret.encode(), wait_seconds)


def configure(instance, schema, attributes):
    from linear import LinearError, Secret, action

    account = action(instance, "account", None)
    organization = account.get("organization")
    organization_id = uuid_id(organization.get("id")) if isinstance(organization, dict) else None
    if not organization_id:
        raise LinearError("account", "Linear did not return an organization ID.")
    try:
        result = subprocess.run(
            ["/usr/bin/zenity", "--password", "--title=Herdr · Linear webhook signing secret"],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
        )
    except OSError:
        raise LinearError("prompt", "Could not open the local signing-secret prompt.") from None
    if result.returncode == 1:
        print("Webhook configuration cancelled.")
        return
    if result.returncode:
        raise LinearError("prompt", "Could not open the local signing-secret prompt.")
    secret = result.stdout.strip()
    if not valid_signing_secret(secret):
        raise LinearError("secret", "Enter the Linear webhook signing secret.")
    saved = Secret.password_store_sync(
        schema, attributes, Secret.COLLECTION_DEFAULT, "Herdr Linear webhook",
        json.dumps({"organization": organization_id, "secret": secret}), None,
    )
    if not saved:
        raise LinearError("keyring", "Ubuntu Keyring did not save the webhook credentials.")
    print("Saved the Linear webhook credentials.")


def main():
    parser = argparse.ArgumentParser(description="Local Linear webhook receiver for Herdr")
    commands = parser.add_subparsers(dest="command", required=True)
    for command in ("configure", "serve"):
        commands.add_parser(command).add_argument("instance")
    args = parser.parse_args()
    if not os.path.isabs(args.instance):
        parser.error("Use the absolute Herdr home path.")

    from linear import GLib, LinearError, Secret

    schema = Secret.Schema.new(
        "dev.herdr.LinearWebhook",
        Secret.SchemaFlags.NONE,
        {"instance": Secret.SchemaAttributeType.STRING},
    )
    attributes = {"instance": args.instance}
    try:
        if args.command == "configure":
            configure(args.instance, schema, attributes)
            return
        saved = Secret.password_lookup_sync(schema, attributes, None)
        if not saved:
            parser.exit(1, "Run webhook.py configure to save the Linear webhook credentials.\n")
        credentials = json.loads(saved)
        if not isinstance(credentials, dict):
            raise ValueError("Invalid webhook credentials.")
        with make_server(credentials.get("organization"), credentials.get("secret")) as server:
            server.serve_forever()
    except GLib.Error:
        parser.exit(1, "Could not access Ubuntu Keyring.\n")
    except LinearError as error:
        parser.exit(1, f"{error}\n")
    except (ValueError, AttributeError):
        parser.exit(1, "Could not read the Linear webhook credentials.\n")
    except OSError:
        parser.exit(1, f"Could not listen on {HOST}:{PORT}.\n")
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
