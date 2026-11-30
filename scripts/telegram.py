"""Configure the LokiGastos Telegram bot or issue one-use driver invitations."""
import argparse
import getpass
import json
import re
import secrets
import subprocess
import sys
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]


def convex(target, *args, secret_input=None):
    cli = ROOT / "node_modules/.bin/convex"
    result = subprocess.run(
        [str(cli), *args, "--deployment", target], cwd=ROOT,
        input=secret_input or "", text=True, capture_output=True, timeout=90,
    )
    if result.returncode:
        raise ValueError("Convex rechazó la operación. Revisa la sesión, el destino y que el código esté desplegado.")
    return result.stdout.strip()


def telegram(token, method, **body):
    request = Request(
        f"https://api.telegram.org/bot{token}/{method}",
        data=json.dumps(body).encode(), headers={"Content-Type": "application/json"},
    )
    try:
        with urlopen(request, timeout=20) as response:
            payload = json.load(response)
    except (URLError, TimeoutError, ValueError):
        raise ValueError(f"Telegram no respondió correctamente a {method}. Revisa el token y la conexión.") from None
    if not payload.get("ok"):
        raise ValueError(f"Telegram rechazó {method}.")
    return payload["result"]


def require_target(value):
    if not re.fullmatch(r"[a-z][a-z0-9-]+-[0-9]+", value):
        raise argparse.ArgumentTypeError("Indica el nombre exacto del deployment (ej. enchanted-snail-101).")
    return value


def setup(target, url):
    if not sys.stdin.isatty():
        raise ValueError("Ejecuta setup en un terminal privado para ingresar el token sin eco.")
    token = getpass.getpass("Token de BotFather (oculto): ").strip()
    if not re.fullmatch(r"\d+:[\w-]+", token, re.ASCII):
        raise ValueError("El token tiene un formato inválido.")
    bot = telegram(token, "getMe")
    current = telegram(token, "getWebhookInfo")
    if current.get("url") not in ("", url):
        raise ValueError("Este bot ya entrega mensajes a otro destino. Usa un bot propio de este deployment.")
    print(f"Bot @{bot['username']} → {url}")
    if input("Confirma escribiendo el nombre del deployment: ").strip() != target:
        raise ValueError("Cancelado antes de cambiar la configuración.")
    previous = convex(target, "env", "get", "TELEGRAM_BOT_TOKEN")
    if previous and previous.split(":", 1)[0] != token.split(":", 1)[0]:
        raise ValueError("Este deployment ya tiene otro bot. Desvincula el bot anterior antes de reemplazarlo.")
    hook_secret = convex(target, "env", "get", "TELEGRAM_WEBHOOK_SECRET")
    if not hook_secret:
        hook_secret = secrets.token_urlsafe(32)
        convex(target, "env", "set", "TELEGRAM_WEBHOOK_SECRET", secret_input=hook_secret)
    convex(target, "env", "set", "TELEGRAM_BOT_TOKEN", secret_input=token)
    telegram(token, "setWebhook", url=url, secret_token=hook_secret,
             max_connections=1, allowed_updates=["message", "callback_query"])
    if telegram(token, "getWebhookInfo").get("url") != url:
        raise ValueError("El webhook registrado no coincide con el destino.")
    print("Webhook registrado. Verifica ahora la recepción con un chat de prueba.")


def setup_vision(target):
    if not sys.stdin.isatty():
        raise ValueError("Usa una terminal privada para ingresar la clave de Cloud Vision.")
    print("Activar el OCR permite enviar fotos de boletas a Google Cloud Vision. El uso puede generar cargos.")
    if input("Confirma escribiendo el nombre del deployment: ").strip() != target:
        raise ValueError("Cancelado antes de cambiar la configuración.")
    key = getpass.getpass("Clave API de Google Cloud Vision (oculta): ").strip()
    if not key or any(char.isspace() for char in key):
        raise ValueError("La clave no puede estar vacía ni contener espacios.")
    convex(target, "env", "set", "GOOGLE_VISION_API_KEY", secret_input=key)
    print("Clave guardada. Verifica la lectura enviando una boleta de prueba.")


def invite(target, url, name):
    if not name or not name.strip():
        raise ValueError("Indica el nombre del chofer.")
    if not sys.stdout.isatty():
        raise ValueError("Ejecuta invite en un terminal privado para recibir el enlace.")
    token = convex(target, "env", "get", "TELEGRAM_BOT_TOKEN")
    if not token:
        raise ValueError("Este deployment aún no tiene token. Ejecuta setup.")
    username = telegram(token, "getMe")["username"]
    if telegram(token, "getWebhookInfo").get("url") != url:
        raise ValueError("El webhook del bot no coincide con este deployment.")
    code = secrets.token_urlsafe(32)
    convex(target, "run", "telegramState:invite", json.dumps({"name": name.strip(), "code": code}))
    print(f"Invitación privada para {name.strip()} (un solo uso): https://t.me/{username}?start={code}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for action in ("setup", "invite", "status", "vision-setup"):
        command = commands.add_parser(action)
        command.add_argument("--deployment", required=True, type=require_target)
        if action == "invite":
            command.add_argument("--name", required=True)
    args = parser.parse_args()
    target = args.deployment
    url = f"https://{target}.convex.site/telegram"
    print(f"Destino Convex: {target}", flush=True)
    if args.command == "setup":
        setup(target, url)
    elif args.command == "vision-setup":
        setup_vision(target)
    elif args.command == "invite":
        invite(target, url, args.name)
    else:
        token = convex(target, "env", "get", "TELEGRAM_BOT_TOKEN")
        if not token:
            raise ValueError("Sin token configurado en este destino.")
        info = telegram(token, "getWebhookInfo")
        if info.get("url") != url:
            raise ValueError("El webhook del bot no coincide con este deployment.")
        print(f"Webhook registrado en el destino. Entregas pendientes: {info.get('pending_update_count', 0)}.")
        if info.get("last_error_date"):
            print(f"Último error de entrega registrado (Unix): {info['last_error_date']}.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.SubprocessError, KeyboardInterrupt, EOFError) as error:
        sys.exit(str(error) if isinstance(error, ValueError) else "No se completó la operación. Revisa tu conexión y el CLI de Convex.")
