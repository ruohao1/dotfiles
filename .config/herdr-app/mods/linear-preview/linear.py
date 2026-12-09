import argparse
import json
import re
import subprocess
from hashlib import sha256
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urlsplit
from urllib.request import Request, urlopen

import gi

gi.require_version("Secret", "1")
from gi.repository import GLib, Secret


SCHEMA = Secret.Schema.new(
    "dev.herdr.Linear",
    Secret.SchemaFlags.NONE,
    {"instance": Secret.SchemaAttributeType.STRING},
)
ACCOUNT = "query { viewer { id } organization { id name } }"
PROJECTS = """
query Projects($after: String) {
  projects(first: 50, after: $after, orderBy: updatedAt) {
    nodes { id name icon color }
    pageInfo { hasNextPage endCursor }
  }
}
"""
PROGRESS = """
query ProjectProgress($id: String!) {
  project(id: $id) {
    id name icon color startedAt startDate completedAt
    scopeHistory inProgressScopeHistory completedScopeHistory
  }
}
"""
ISSUES = """
query ProjectIssues($id: String!, $after: String) {
  project(id: $id) {
    issues(first: 50, after: $after, orderBy: updatedAt) {
      nodes {
        id identifier title url priority updatedAt
        state { id name type color team { key } }
        cycle { id name number startsAt isActive isFuture team { key } }
        parent { id }
        assignee { id name displayName avatarUrl }
        attachments(first: 10) {
          nodes { url sourceType }
          pageInfo { hasNextPage endCursor }
        }
        labels(first: 10) {
          nodes { id name color }
          pageInfo { hasNextPage endCursor }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}
"""
ATTACHMENTS = """
query IssueAttachments($id: String!, $after: String) {
  issue(id: $id) {
    attachments(first: 50, after: $after) {
      nodes { url sourceType }
      pageInfo { hasNextPage endCursor }
    }
  }
}
"""
LABELS = """
query IssueLabels($id: String!, $after: String) {
  issue(id: $id) {
    labels(first: 10, after: $after) {
      nodes { id name color }
      pageInfo { hasNextPage endCursor }
    }
  }
}
"""


class LinearError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def query(key, document, variables=None):
    request = Request(
        "https://api.linear.app/graphql",
        data=json.dumps({"query": document, "variables": variables or {}}).encode(),
        headers={"Content-Type": "application/json"},
    )
    request.add_unredirected_header("Authorization", key)
    try:
        with urlopen(request, timeout=12) as response:
            data = json.loads(response.read(4 * 1024 * 1024))
    except HTTPError as error:
        if error.code == 401:
            raise LinearError("auth", "Linear refused access. Check the key and its Read permission.") from None
        if error.code == 403:
            raise LinearError("api", "Linear denied access. Check the key’s Read permission and team access.") from None
        if error.code == 429:
            raise LinearError("rate", "Linear is limiting requests. Try again in a minute.") from None
        raise LinearError("api", f"Linear returned HTTP {error.code}.") from None
    except (URLError, TimeoutError, OSError):
        raise LinearError("network", "Could not reach Linear. Try again.") from None
    except ValueError:
        raise LinearError("api", "Linear returned an unreadable response.") from None

    if data.get("errors"):
        codes = {str(error.get("extensions", {}).get("code", "")).upper() for error in data["errors"]}
        if codes & {"AUTHENTICATION_ERROR", "UNAUTHENTICATED"}:
            raise LinearError("auth", "Linear rejected the API key.")
        if codes & {"RATELIMITED", "RATE_LIMITED"}:
            raise LinearError("rate", "Linear is limiting requests. Try again in a minute.")
        raise LinearError("api", "Linear could not read this data. Check the key’s team access.")
    if not isinstance(data.get("data"), dict):
        raise LinearError("api", "Linear returned no data.")
    return data["data"]


def pages(key, document, path, variables=None, first_page=None):
    variables = dict(variables or {})
    rows = []
    seen = {variables["after"]} if variables.get("after") else set()
    page = first_page
    while True:
        if page is None:
            page = query(key, document, variables)
            for field in path:
                page = page.get(field)
                if not isinstance(page, dict):
                    raise LinearError("api", "Linear could not read this project.")
        rows.extend(page["nodes"])
        if not page["pageInfo"]["hasNextPage"]:
            return rows
        cursor = page["pageInfo"]["endCursor"]
        if not cursor or cursor in seen:
            raise LinearError("api", "Linear returned an invalid page cursor.")
        seen.add(cursor)
        variables["after"] = cursor
        page = None


def pull_request(attachment):
    url = attachment["url"]
    if not url.startswith("https://") or "\\" in url or any(char.isspace() for char in url):
        return None
    try:
        target = urlsplit(url)
    except ValueError:
        return None
    if not target.hostname or target.username is not None:
        return None
    source = attachment["sourceType"]
    if target.hostname == "github.com" or source == "github":
        match = re.fullmatch(r"/[^/]+/([^/]+)/pull/([0-9]+)/?", target.path)
    elif target.hostname == "gitlab.com" or source == "gitlab":
        match = re.fullmatch(r"/(?:[^/]+/)+([^/]+)/-/merge_requests/([0-9]+)/?", target.path)
    else:
        return None
    if match:
        repo, number = match.groups()
        return {"label": f"{unquote(repo)} #{number}", "url": url}
    return None


def project_issues(key, identifier):
    issues = pages(key, ISSUES, ("project", "issues"), {"id": identifier})
    for issue in issues:
        variables = {"id": issue["id"]}
        attachments = pages(key, ATTACHMENTS, ("issue", "attachments"), variables, issue.pop("attachments"))
        issue["pullRequests"] = [pr for attachment in attachments if (pr := pull_request(attachment))]
        issue["labels"] = {"nodes": pages(key, LABELS, ("issue", "labels"), variables, issue["labels"])}
    return issues


def account(key):
    return query(key, ACCOUNT)


def prompt_key():
    result = subprocess.run(
        ["/usr/bin/zenity", "--password", "--title=Herdr · Linear API key"],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
    )
    if result.returncode == 1:
        return None
    if result.returncode:
        raise LinearError("prompt", "Could not open the local API key prompt.")
    key = result.stdout.strip()
    if not key or not key.isascii() or not key.isprintable():
        raise LinearError("auth", "Enter a Linear API key.")
    return key


def store_key(instance, key):
    saved = Secret.password_store_sync(
        SCHEMA, {"instance": instance}, Secret.COLLECTION_DEFAULT, "Herdr Linear", key, None,
    )
    if not saved:
        raise LinearError("keyring", "Ubuntu Keyring did not save the key.")


def connect(instance):
    key = prompt_key()
    if key is None:
        return {"cancelled": True}
    account(key)
    store_key(instance, key)
    return {"connected": True}


def action(instance, command, identifier):
    if command == "connect":
        return connect(instance)
    if command == "avatars":
        try:
            from avatars import avatar_paths
        except (ImportError, ValueError):
            return {"paths": {}}
        return {"paths": avatar_paths(instance, identifier)}
    key = Secret.password_lookup_sync(SCHEMA, {"instance": instance}, None)
    if not key:
        raise LinearError("missing", "Connect a read-only Linear API key.")
    fingerprint = sha256(key.encode()).hexdigest()
    if command == "account":
        return {**account(key), "keyFingerprint": fingerprint}
    if command == "projects":
        return {"projects": pages(key, PROJECTS, ("projects",))}
    if not identifier:
        raise LinearError("selection", "Select a Linear project.")
    if command == "progress":
        project = query(key, PROGRESS, {"id": identifier}).get("project")
        if not isinstance(project, dict):
            raise LinearError("api", "Linear could not read this project.")
        return {"project": project, "keyFingerprint": fingerprint}
    return {"issues": project_issues(key, identifier), "keyFingerprint": fingerprint}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("instance")
    parser.add_argument("command", choices=["connect", "account", "projects", "issues", "progress", "avatars"])
    parser.add_argument("identifier", nargs="?")
    args = parser.parse_args()
    try:
        result = action(args.instance, args.command, args.identifier)
    except LinearError as error:
        result = {"error": str(error), "code": error.code}
    except GLib.Error:
        result = {"error": "Could not access Ubuntu Keyring.", "code": "keyring"}
    except (KeyError, TypeError, AttributeError):
        result = {"error": "Linear returned an unexpected response.", "code": "api"}
    except OSError:
        result = {"error": "Could not open the local API key prompt.", "code": "prompt"}
    print(json.dumps(result))


if __name__ == "__main__":
    main()
