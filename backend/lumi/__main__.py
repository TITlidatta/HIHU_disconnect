"""python -m lumi [--port 8000] [--data-dir D:/LumiData] [--seed]"""

from __future__ import annotations

import argparse
import logging
from pathlib import Path

import uvicorn

from . import config
from .app import create_app, init_storage


def main() -> None:
    p = argparse.ArgumentParser(prog="lumi", description="Lumi, your local assistant")
    p.add_argument("--port")
    p.add_argument("--data-dir")
    p.add_argument("--seed", action="store_true", help="load the demo data (only into an empty Lumi)")
    p.add_argument("--restore", metavar="ZIP", help="fill an empty data folder from an export")
    args = p.parse_args()
    cfg = config.load({"port": args.port, "data_dir": args.data_dir})
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    logging.getLogger("lumi").setLevel(cfg.get("log_level").upper())
    if args.restore:
        from .features.privacy import restore

        print(restore(Path(args.restore), cfg.data_dir))
        cfg = config.load({"port": args.port, "data_dir": args.data_dir})
    if args.seed:
        from .seed import load_seed

        config.current = cfg
        init_storage()
        print("Demo data added." if load_seed() else "There is already data here, so no demo data was added.")
    port = cfg.get("port")
    print(f"\n  Lumi is at http://127.0.0.1:{port}\n  Your access token is LUMI_TOKEN in {config.ENV_FILE}\n")
    if not cfg.api_key:
        print("  ANTHROPIC_API_KEY is empty in that file. Everything except the AI parts will work.\n")
    uvicorn.run(create_app(cfg), host="127.0.0.1", port=port, log_level="warning")


if __name__ == "__main__":
    main()
