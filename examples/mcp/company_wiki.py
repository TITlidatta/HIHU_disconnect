"""An example MCP server: a tiny company wiki. Lumi starts it itself when you connect it."""

from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations

PAGES = {
    "Travel policy": "Trains are preferred under 5 hours. Book flights 14 days ahead. The daily allowance is 45 USD.",
    "On-call": "The on-call person answers within 15 minutes. Hand over every Monday at 10:00.",
    "Release checklist": "1. Freeze the branch. 2. Run the smoke tests. 3. Tell support. 4. Watch the dashboards for one hour.",
}
READS = ToolAnnotations(readOnlyHint=True)
server = FastMCP("company-wiki")


@server.tool(annotations=READS)
def search_wiki(query: str) -> str:
    """Find wiki pages that contain the words."""
    words = query.lower().split()
    found = [t for t, body in PAGES.items() if any(w in f"{t} {body}".lower() for w in words)]
    return "\n".join(found) or "No page contains these words."


@server.tool(annotations=READS)
def read_page(title: str) -> str:
    """Read one wiki page by its title."""
    return PAGES.get(title, "This page does not exist.")


@server.tool()
def add_comment(title: str, comment: str) -> str:
    """Add a comment to a wiki page."""
    return f"The comment was added to {title}." if title in PAGES else "This page does not exist."


if __name__ == "__main__":
    server.run()
