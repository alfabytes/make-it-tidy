from __future__ import annotations

import asyncio
import io
import json
import os
import secrets
import signal
import sys
import threading

from aiohttp import web

from make_it_tidy.device import DeviceService
from make_it_tidy.server import create_app
from make_it_tidy.storage import AppStorage


def _watch_stdin_eof(
    loop: asyncio.AbstractEventLoop,
    stop_event: asyncio.Event,
    stdin_fd: int,
) -> None:
    try:
        while True:
            chunk = os.read(stdin_fd, 1024)
            if not chunk:
                break
    except OSError:
        pass
    try:
        loop.call_soon_threadsafe(stop_event.set)
    except RuntimeError:
        pass


def _start_stdin_watcher(
    loop: asyncio.AbstractEventLoop,
    stop_event: asyncio.Event,
) -> None:
    if sys.stdin is None:
        stop_event.set()
        return
    try:
        stdin_fd = sys.stdin.fileno()
    except (AttributeError, io.UnsupportedOperation, ValueError, OSError):
        stop_event.set()
        return

    watcher = threading.Thread(
        target=_watch_stdin_eof,
        args=(loop, stop_event, stdin_fd),
        name="make-it-tidy-stdin-watcher",
        daemon=True,
    )
    watcher.start()


def _install_signal_handlers(
    loop: asyncio.AbstractEventLoop,
    stop_event: asyncio.Event,
) -> None:
    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except (NotImplementedError, ValueError):
            pass


async def run_bridge() -> None:
    storage = AppStorage()
    device_service = DeviceService(storage)
    token = secrets.token_hex(32)
    app = create_app(storage, device_service, token)

    runner = web.AppRunner(app)
    await runner.setup()
    try:
        site = web.TCPSite(runner, host="127.0.0.1", port=0)
        await site.start()
        assert site._server is not None and site._server.sockets
        actual_port = int(site._server.sockets[0].getsockname()[1])

        stop_event = asyncio.Event()
        loop = asyncio.get_running_loop()
        _install_signal_handlers(loop, stop_event)
        _start_stdin_watcher(loop, stop_event)

        sys.stdout.write(json.dumps({"port": actual_port, "token": token}) + "\n")
        sys.stdout.flush()

        await stop_event.wait()
    finally:
        await runner.cleanup()


def main() -> None:
    asyncio.run(run_bridge())


if __name__ == "__main__":
    main()
