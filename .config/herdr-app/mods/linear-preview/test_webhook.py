import hmac
import json
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor, TimeoutError
from http.client import HTTPConnection
from urllib.parse import urlencode

from webhook import make_server


ORGANIZATION = "6a58c3c4-d2a8-4578-84cf-c0646d3f7921"
OTHER_ORGANIZATION = "9a7ef4cc-7a82-4c0c-96fe-7d7a8334ec5c"
PROJECT = "f66df04d-22bf-4770-a91a-593a21db1426"
OTHER_PROJECT = "757fd133-ec41-4f3f-84ca-acb1238a7ced"
THIRD_PROJECT = "fe5899bd-e702-4b54-ab08-42a363a40e85"
ISSUE = "062c4ccf-37d1-4469-acb7-ec0401d124d5"
SIGNING_SECRET = "synthetic-webhook-test-secret"


def issue_event(**fields):
    return {
        "action": "update",
        "type": "Issue",
        "organizationId": ORGANIZATION,
        "webhookTimestamp": int(time.time() * 1000),
        "data": {"id": ISSUE, "identifier": "TEST-1", "title": "Synthetic issue", "projectId": PROJECT},
        "updatedFrom": {"title": "Previous title"},
        **fields,
    }


class WebhookTests(unittest.TestCase):
    def setUp(self):
        self.receiver = self.start_receiver()

    def start_receiver(self, wait_seconds=0.15):
        receiver = make_server(ORGANIZATION, SIGNING_SECRET, port=0, wait_seconds=wait_seconds)
        runner = threading.Thread(target=receiver.serve_forever, kwargs={"poll_interval": 0.01})
        runner.start()
        self.addCleanup(runner.join)
        self.addCleanup(receiver.server_close)
        self.addCleanup(receiver.shutdown)
        return receiver

    def request(self, method, path, body=None, headers=None, receiver=None):
        connection = HTTPConnection(*(receiver or self.receiver).server_address, timeout=3)
        try:
            connection.request(method, path, body, headers or {})
            with connection.getresponse() as response:
                body = response.read()
                return response.status, json.loads(body) if body else None
        finally:
            connection.close()

    def deliver(self, event, *, secret=SIGNING_SECRET, path="/linear-webhook", headers=None, receiver=None):
        body = json.dumps(event, indent=2).encode()
        signature = hmac.new(secret.encode(), body, "sha256").hexdigest()
        return self.request("POST", path, body, {
            "Content-Type": "application/json; charset=utf-8",
            "Linear-Signature": signature,
            **(headers or {}),
        }, receiver=receiver)[0]

    def cursor(self, project=PROJECT, cursor=None, *, receiver=None):
        query = {"organization": ORGANIZATION, "project": project}
        if cursor is not None:
            query["cursor"] = cursor
        status, response = self.request("GET", f"/changes?{urlencode(query)}", receiver=receiver)
        self.assertEqual(status, 200)
        self.assertIsInstance(response["cursor"], str)
        return response["cursor"]

    def test_signed_issue_actions_refresh_only_the_affected_project(self):
        unrelated = self.cursor(OTHER_PROJECT)
        for action in ("create", "update", "remove"):
            with self.subTest(action=action):
                previous = self.cursor()
                self.assertEqual(self.deliver(issue_event(action=action)), 200)
                self.assertNotEqual(self.cursor(), previous)
                self.assertEqual(self.cursor(OTHER_PROJECT), unrelated)

    def test_rejects_bad_signatures_and_out_of_window_timestamps(self):
        before = self.cursor()
        now = int(time.time() * 1000)
        self.assertEqual(self.deliver(issue_event(), secret="different-secret"), 401)
        self.assertEqual(self.deliver(issue_event(), headers={"Linear-Signature": "invalid"}), 401)
        for timestamp in (now - 61_000, now + 61_000, str(now), True):
            with self.subTest(timestamp=timestamp):
                self.assertEqual(self.deliver(issue_event(webhookTimestamp=timestamp)), 401)
        self.assertEqual(self.cursor(), before)

    def test_rejects_other_organizations_from_both_routes(self):
        before = self.cursor()
        self.assertEqual(self.deliver(issue_event(organizationId=OTHER_ORGANIZATION)), 403)
        self.assertEqual(self.deliver(issue_event(type="Comment", organizationId=OTHER_ORGANIZATION)), 403)
        status, _ = self.request("GET", f"/changes?organization={OTHER_ORGANIZATION}&project={PROJECT}")
        self.assertEqual(status, 403)
        self.assertEqual(self.cursor(), before)

    def test_changes_both_projects_on_moves(self):
        before = [self.cursor(project) for project in (PROJECT, OTHER_PROJECT, THIRD_PROJECT)]
        event = issue_event(updatedFrom={"projectId": OTHER_PROJECT})
        self.assertEqual(self.deliver(event), 200)
        self.assertNotEqual(self.cursor(), before[0])
        self.assertNotEqual(self.cursor(OTHER_PROJECT), before[1])
        self.assertEqual(self.cursor(THIRD_PROJECT), before[2])

    def test_changes_previous_project_when_an_issue_leaves_it(self):
        before = self.cursor()
        unrelated = self.cursor(OTHER_PROJECT)
        event = issue_event(data={"id": ISSUE, "projectId": None}, updatedFrom={"projectId": PROJECT})
        self.assertEqual(self.deliver(event), 200)
        self.assertNotEqual(self.cursor(), before)
        self.assertEqual(self.cursor(OTHER_PROJECT), unrelated)

    def test_changes_all_projects_when_a_project_is_unknown(self):
        attachment = {
            "id": "172090ca-fc38-4a2d-b606-ae026447b56a",
            "issueId": ISSUE,
            "title": "Synthetic pull request",
            "url": "https://github.com/example/example/pull/42",
        }
        cases = [
            issue_event(data={"id": ISSUE}),
            *(issue_event(type="Attachment", action=action, data=attachment)
              for action in ("create", "update", "remove")),
        ]
        for event in cases:
            with self.subTest(type=event["type"], action=event["action"]):
                previous = self.cursor()
                unrelated = self.cursor(OTHER_PROJECT)
                self.assertEqual(self.deliver(event), 200)
                self.assertNotEqual(self.cursor(), previous)
                self.assertNotEqual(self.cursor(OTHER_PROJECT), unrelated)

    def test_scopes_update_to_workspace_when_previous_fields_are_missing(self):
        unrelated = self.cursor(OTHER_PROJECT)
        event = issue_event()
        del event["updatedFrom"]
        self.assertEqual(self.deliver(event), 200)
        self.assertNotEqual(self.cursor(OTHER_PROJECT), unrelated)

    def test_ignores_other_kinds_of_change(self):
        previous = self.cursor()
        self.assertEqual(self.deliver(issue_event(type="Comment")), 200)
        self.assertEqual(self.deliver(issue_event(action="unsupported")), 200)
        self.assertEqual(self.cursor(), previous)

    def test_route_and_request_limits(self):
        event = issue_event()
        self.assertEqual(self.deliver(event, path="//linear-webhook"), 404)
        self.assertEqual(self.deliver(event, path="/linear-webhook?query"), 404)
        self.assertEqual(self.request("GET", "/linear-webhook")[0], 404)
        self.assertEqual(self.deliver(event, headers={"Content-Length": "1048577"}), 413)
        self.assertEqual(self.deliver(event, headers={"Transfer-Encoding": "chunked"}), 400)
        self.assertEqual(self.request("GET", f"/changes?organization={ORGANIZATION}&project=bad")[0], 400)

    def test_webhook_wakes_an_existing_poll(self):
        receiver = self.start_receiver(wait_seconds=2)
        previous = self.cursor(receiver=receiver)
        started = threading.Event()

        def wait_for_change():
            started.set()
            return self.cursor(cursor=previous, receiver=receiver)

        with ThreadPoolExecutor(max_workers=1) as pool:
            waiting = pool.submit(wait_for_change)
            self.assertTrue(started.wait(timeout=1))
            with self.assertRaises(TimeoutError):
                waiting.result(timeout=0.05)
            self.assertEqual(self.deliver(issue_event(), receiver=receiver), 200)
            self.assertNotEqual(waiting.result(timeout=1), previous)

    def test_same_cursor_waits_until_unchanged_response(self):
        previous = self.cursor()
        start = time.monotonic()
        self.assertEqual(self.cursor(cursor=previous), previous)
        self.assertGreaterEqual(time.monotonic() - start, 0.1)

    def test_cursor_from_before_restart_is_replaced(self):
        previous = self.cursor()
        receiver = self.start_receiver()
        self.assertNotEqual(self.cursor(cursor=previous, receiver=receiver), previous)


class WebhookCredentialTests(unittest.TestCase):
    def test_refuses_to_listen_with_an_empty_signing_secret(self):
        with self.assertRaises(ValueError):
            with make_server(ORGANIZATION, "", port=0):
                pass


if __name__ == "__main__":
    unittest.main()
