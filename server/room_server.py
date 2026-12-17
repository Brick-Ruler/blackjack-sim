import asyncio
import base64
import hashlib
import json
import os
import random
import secrets
import struct
import time

WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

SUITS = [
    {"symbol": "♠", "name": "spades", "color": "black"},
    {"symbol": "♥", "name": "hearts", "color": "red"},
    {"symbol": "♦", "name": "diamonds", "color": "red"},
    {"symbol": "♣", "name": "clubs", "color": "black"},
]

RANKS = [
    {"rank": "A", "value": 11, "hiLo": -1},
    {"rank": "2", "value": 2, "hiLo": 1},
    {"rank": "3", "value": 3, "hiLo": 1},
    {"rank": "4", "value": 4, "hiLo": 1},
    {"rank": "5", "value": 5, "hiLo": 1},
    {"rank": "6", "value": 6, "hiLo": 1},
    {"rank": "7", "value": 7, "hiLo": 0},
    {"rank": "8", "value": 8, "hiLo": 0},
    {"rank": "9", "value": 9, "hiLo": 0},
    {"rank": "10", "value": 10, "hiLo": -1},
    {"rank": "J", "value": 10, "hiLo": -1},
    {"rank": "Q", "value": 10, "hiLo": -1},
    {"rank": "K", "value": 10, "hiLo": -1},
]


class ServerShoe:
    def __init__(self, decks=6, penetration=0.75):
        self.decks = decks
        self.penetration = penetration
        self.cards = []
        self.running_count = 0
        self.uid_counter = 1
        self.shuffle()

    @property
    def total_cards(self):
        return self.decks * 52

    @property
    def remaining(self):
        return len(self.cards)

    @property
    def dealt_count(self):
        return self.total_cards - len(self.cards)

    @property
    def true_count(self):
        rem_decks = max(0.5, len(self.cards) / 52.0)
        return self.running_count / rem_decks

    def needs_reshuffle(self):
        return self.dealt_count >= int(self.total_cards * self.penetration) or len(self.cards) < 15

    def shuffle(self):
        deck = []
        for _ in range(self.decks):
            for s in SUITS:
                for r in RANKS:
                    deck.append({
                        "rank": r["rank"],
                        "value": r["value"],
                        "hiLo": r["hiLo"],
                        "suit": s["symbol"],
                        "color": s["color"],
                        "faceDown": False,
                    })
        random.shuffle(deck)
        self.cards = deck
        self.running_count = 0

    def draw(self, face_down=False):
        if not self.cards:
            self.shuffle()
        c = dict(self.cards.pop())
        c["faceDown"] = face_down
        c["uid"] = f"c_{self.uid_counter}"
        self.uid_counter += 1
        if not face_down:
            self.running_count += c["hiLo"]
        return c

    def reveal(self, card):
        if card and card.get("faceDown"):
            card["faceDown"] = False
            self.running_count += card["hiLo"]


def eval_hand(cards, is_split=False):
    visible = [c for c in cards if not c.get("faceDown")]
    if not visible:
        return {"total": 0, "isSoft": False, "isBust": False, "isBlackjack": False, "isTwentyOne": False}
    total = sum(c["value"] for c in visible)
    aces = sum(1 for c in visible if c["rank"] == "A")
    while total > 21 and aces > 0:
        total -= 10
        aces -= 1
    return {
        "total": total,
        "isSoft": aces > 0,
        "isBust": total > 21,
        "isBlackjack": (not is_split) and len(visible) == 2 and total == 21,
        "isTwentyOne": total == 21,
    }


def should_dealer_hit(cards, rules):
    ev = eval_hand(cards)
    if ev["total"] < 17:
        return True
    if ev["total"] == 17 and ev["isSoft"] and rules.get("soft17") == "H17":
        return True
    return False


def redact_card(card):
    if card.get("faceDown"):
        return {"faceDown": True, "uid": card.get("uid")}
    return card


class Room:
    def __init__(self, code, rules, seat_configs):
        self.code = code
        self.rules = rules
        self.shoe = ServerShoe(rules.get("decks", 6), rules.get("penetration", 0.75))
        self.players = []
        for idx, sc in enumerate(seat_configs[:5]):
            stack = max(50, int(sc.get("stack", 1000)))
            self.players.append({
                "id": idx + 1,
                "name": (sc.get("name") or f"Player {idx + 1}")[:16],
                "stack": stack,
                "initialBuyIn": stack,
                "totalRebuys": 0,
                "currentBet": 0,
                "lastBet": 25,
                "sittingOut": False,
                "insuranceBet": 0,
                "hands": [],
                "claimedBy": None,
            })
        self.phase = "betting"
        self.dealer_cards = []
        self.dealer_hole_revealed = False
        self.dealer_status = ""
        self.active_turn = {"playerIdx": 0, "handIdx": 0}
        self.insurance_idx = 0
        self.rounds_played = 0
        self.session_active = True
        self.clients = {}  # ws -> {"role": "dealer"|"player", "seatId": int|None, "token": str}
        self.last_activity = time.time()

    def public_state(self):
        return {
            "type": "room_state",
            "roomCode": self.code,
            "sessionActive": self.session_active,
            "roundsPlayed": self.rounds_played,
            "rules": self.rules,
            "phase": self.phase,
            "dealerCards": [redact_card(c) for c in self.dealer_cards],
            "dealerHoleRevealed": self.dealer_hole_revealed,
            "dealerStatus": self.dealer_status,
            "activeTurn": self.active_turn,
            "insuranceIdx": self.insurance_idx,
            "shoe": {
                "remaining": self.shoe.remaining,
                "totalCards": self.shoe.total_cards,
                "dealtCount": self.shoe.dealt_count,
                "discardCount": self.shoe.dealt_count,
                "runningCount": self.shoe.running_count,
                "trueCount": self.shoe.true_count,
                "needsReshuffle": self.shoe.needs_reshuffle(),
            },
            "players": [
                {
                    **p,
                    "hands": [
                        {**h, "cards": [redact_card(c) for c in h["cards"]]}
                        for h in p["hands"]
                    ],
                }
                for p in self.players
            ],
        }


ROOMS = {}


# ================================
# Minimal Zero-Dependency WebSocket
# ================================
async def ws_send(writer, obj):
    payload = json.dumps(obj).encode("utf-8")
    header = bytearray([0x81])
    length = len(payload)
    if length <= 125:
        header.append(length)
    elif length <= 65535:
        header.append(126)
        header.extend(struct.pack("!H", length))
    else:
        header.append(127)
        header.extend(struct.pack("!Q", length))
    writer.write(bytes(header) + payload)
    await writer.drain()


async def ws_recv(reader):
    while True:
        hdr = await reader.readexactly(2)
        opcode = hdr[0] & 0x0F
        masked = (hdr[1] & 0x80) != 0
        length = hdr[1] & 0x7F
        if length == 126:
            length = struct.unpack("!H", await reader.readexactly(2))[0]
        elif length == 127:
            length = struct.unpack("!Q", await reader.readexactly(8))[0]
        mask_key = await reader.readexactly(4) if masked else b""
        data = bytearray(await reader.readexactly(length))
        if masked:
            for i in range(length):
                data[i] ^= mask_key[i % 4]
        if opcode == 0x8:  # close
            return None
        if opcode == 0x9:  # ping -> pong
            continue
        if opcode == 0x1:  # text
            return data.decode("utf-8")


async def broadcast(room):
    state = room.public_state()
    dead = []
    for writer in list(room.clients.keys()):
        try:
            await ws_send(writer, state)
        except Exception:
            dead.append(writer)
    for w in dead:
        room.clients.pop(w, None)


def find_player_by_seat(room, seat_id):
    for p in room.players:
        if p["id"] == seat_id:
            return p
    return None


def advance_turn(room, from_start=False):
    p_idx = 0 if from_start else room.active_turn["playerIdx"]
    h_idx = 0 if from_start else room.active_turn["handIdx"]
    while p_idx < len(room.players):
        p = room.players[p_idx]
        while h_idx < len(p["hands"]):
            h = p["hands"][h_idx]
            ev = eval_hand(h["cards"], h.get("isSplitHand", False))
            if not h["isStood"] and not h["isSurrendered"] and not ev["isBust"] and not ev["isTwentyOne"]:
                room.active_turn = {"playerIdx": p_idx, "handIdx": h_idx}
                return False
            h_idx += 1
        p_idx += 1
        h_idx = 0
    return True


def settle_room(room):
    room.phase = "settlement"
    dealer_ev = eval_hand(room.dealer_cards)
    bj_payout = room.rules.get("bjPayout", 1.5)

    for p in room.players:
        if p["insuranceBet"] > 0 and dealer_ev["isBlackjack"]:
            p["stack"] += p["insuranceBet"] * 3

        for h in p["hands"]:
            ev = eval_hand(h["cards"], h.get("isSplitHand", False))
            if h["isSurrendered"]:
                h["outcome"] = "surrender"
                h["payoutLabel"] = f"SURRENDER (-${h['bet'] * 0.5:g})"
            elif ev["isBust"]:
                h["outcome"] = "lose"
                h["payoutLabel"] = "BUST"
            elif ev["isBlackjack"] and not dealer_ev["isBlackjack"]:
                win_amt = h["bet"] * bj_payout
                p["stack"] += h["bet"] + win_amt
                h["outcome"] = "bj"
                h["payoutLabel"] = f"BLACKJACK +${win_amt:g}"
            elif dealer_ev["isBlackjack"] and not ev["isBlackjack"]:
                h["outcome"] = "lose"
                h["payoutLabel"] = "DEALER BJ"
            elif dealer_ev["isBust"] or ev["total"] > dealer_ev["total"]:
                p["stack"] += h["bet"] * 2
                h["outcome"] = "win"
                h["payoutLabel"] = f"WIN +${h['bet']:g}"
            elif ev["total"] == dealer_ev["total"]:
                p["stack"] += h["bet"]
                h["outcome"] = "push"
                h["payoutLabel"] = "PUSH"
            else:
                h["outcome"] = "lose"
                h["payoutLabel"] = "LOSE"

    room.rounds_played += 1


async def run_auto_dealer(room):
    if not room.dealer_hole_revealed:
        await asyncio.sleep(0.4)
        room.shoe.reveal(room.dealer_cards[1])
        room.dealer_hole_revealed = True
        await broadcast(room)
        await asyncio.sleep(0.45)

    any_live = any(
        not h["isSurrendered"] and not eval_hand(h["cards"], h.get("isSplitHand", False))["isBust"]
        and not eval_hand(h["cards"], h.get("isSplitHand", False))["isBlackjack"]
        for p in room.players for h in p["hands"]
    )
    if any_live:
        while should_dealer_hit(room.dealer_cards, room.rules):
            room.dealer_cards.append(room.shoe.draw(False))
            await broadcast(room)
            await asyncio.sleep(0.5)

    settle_room(room)
    await broadcast(room)


async def after_insurance(room):
    up_val = room.dealer_cards[0]["value"]
    hole_val = room.dealer_cards[1]["value"]
    if (up_val in (10, 11)) and (up_val + hole_val == 21):
        room.dealer_status = "DEALER BLACKJACK!"
        room.shoe.reveal(room.dealer_cards[1])
        room.dealer_hole_revealed = True
        settle_room(room)
        await broadcast(room)
        return

    for p in room.players:
        if len(p["hands"]) == 1:
            if eval_hand(p["hands"][0]["cards"], False)["isBlackjack"]:
                p["hands"][0]["isStood"] = True

    room.phase = "player_turn"
    all_done = advance_turn(room, from_start=True)
    if all_done:
        room.phase = "dealer_turn"
        await broadcast(room)
        if room.rules.get("dealerMode") == "auto":
            await run_auto_dealer(room)
    else:
        await broadcast(room)


async def handle_message(writer, msg, ctx):
    action = msg.get("type")

    if action == "create_room":
        code = str(random.randint(1000, 9999))
        while code in ROOMS:
            code = str(random.randint(1000, 9999))
        room = Room(code, msg.get("rules", {}), msg.get("players", []))
        ROOMS[code] = room
        ctx["room"] = room
        ctx["role"] = "dealer"
        ctx["seatId"] = None
        room.clients[writer] = {"role": "dealer", "seatId": None}
        await ws_send(writer, {"type": "joined", "role": "dealer", "seatId": None, "roomCode": code})
        await broadcast(room)
        return

    if action == "join_room":
        code = str(msg.get("roomCode", "")).strip()
        room = ROOMS.get(code)
        if not room:
            await ws_send(writer, {"type": "error", "message": f"Room {code} not found"})
            return
        name = (msg.get("name") or "").strip()[:16]
        seat_id = msg.get("seatId")
        chosen = None
        if seat_id:
            cand = find_player_by_seat(room, int(seat_id))
            if cand and (cand["claimedBy"] is None or cand["claimedBy"] == name):
                chosen = cand
        if not chosen:
            for p in room.players:
                if p["claimedBy"] is None:
                    chosen = p
                    break
        if chosen:
            chosen["claimedBy"] = name or chosen["name"]
            if name:
                chosen["name"] = name
            ctx["room"] = room
            ctx["role"] = "player"
            ctx["seatId"] = chosen["id"]
            room.clients[writer] = {"role": "player", "seatId": chosen["id"]}
            await ws_send(writer, {"type": "joined", "role": "player", "seatId": chosen["id"], "roomCode": code})
        else:
            ctx["room"] = room
            ctx["role"] = "spectator"
            ctx["seatId"] = None
            room.clients[writer] = {"role": "spectator", "seatId": None}
            await ws_send(writer, {"type": "joined", "role": "spectator", "seatId": None, "roomCode": code})
        await broadcast(room)
        return

    room = ctx.get("room")
    if not room:
        return
    room.last_activity = time.time()
    role = ctx.get("role")
    my_seat = ctx.get("seatId")

    if action == "bet" and room.phase == "betting":
        seat_id = int(msg.get("seatId", 0))
        if role == "player" and seat_id != my_seat:
            return
        p = find_player_by_seat(room, seat_id)
        if not p or p["sittingOut"]:
            return
        op = msg.get("op")
        if op == "add":
            amt = int(msg.get("amount", 0))
            if amt > 0 and p["stack"] >= amt:
                p["stack"] -= amt
                p["currentBet"] += amt
        elif op == "clear":
            p["stack"] += p["currentBet"]
            p["currentBet"] = 0
        elif op == "rebet":
            target = min(p["lastBet"] or 25, p["stack"] + p["currentBet"])
            p["stack"] += p["currentBet"]
            p["currentBet"] = target
            p["stack"] -= target
        elif op == "double":
            add = min(p["currentBet"], p["stack"])
            p["currentBet"] += add
            p["stack"] -= add
        elif op == "max":
            p["currentBet"] += p["stack"]
            p["stack"] = 0
        await broadcast(room)

    elif action == "toggle_sit" and room.phase in ("betting", "settlement"):
        seat_id = int(msg.get("seatId", 0))
        if role == "player" and seat_id != my_seat:
            return
        p = find_player_by_seat(room, seat_id)
        if p:
            p["sittingOut"] = not p["sittingOut"]
            if p["sittingOut"] and p["currentBet"] > 0:
                p["stack"] += p["currentBet"]
                p["currentBet"] = 0
            await broadcast(room)

    elif action == "rebuy" and room.phase in ("betting", "settlement"):
        seat_id = int(msg.get("seatId", 0))
        if role == "player" and seat_id != my_seat:
            return
        p = find_player_by_seat(room, seat_id)
        if p and p["stack"] == 0:
            amt = max(50, int(msg.get("amount", 1000)))
            p["stack"] += amt
            p["totalRebuys"] += amt
            await broadcast(room)

    elif action == "start_deal" and room.phase == "betting":
        if role != "dealer" and room.rules.get("dealerMode") == "manual":
            return
        active = [p for p in room.players if not p["sittingOut"] and p["currentBet"] > 0]
        if not active:
            return
        if room.shoe.needs_reshuffle():
            room.shoe.shuffle()
        room.phase = "dealing"
        room.dealer_cards = []
        room.dealer_hole_revealed = False
        room.dealer_status = ""
        for p in room.players:
            p["insuranceBet"] = 0
            if not p["sittingOut"] and p["currentBet"] > 0:
                p["lastBet"] = p["currentBet"]
                p["hands"] = [{
                    "cards": [], "bet": p["currentBet"], "isSplitHand": False,
                    "isSplitAces": False, "isDoubled": False, "isStood": False,
                    "isSurrendered": False, "isScratched": False, "outcome": None, "payoutLabel": ""
                }]
                p["currentBet"] = 0
            else:
                p["hands"] = []
        await broadcast(room)

        for p in active:
            p["hands"][0]["cards"].append(room.shoe.draw(False))
            await broadcast(room)
            await asyncio.sleep(0.18)
        room.dealer_cards.append(room.shoe.draw(True))
        await broadcast(room)
        await asyncio.sleep(0.18)

        for p in active:
            p["hands"][0]["cards"].append(room.shoe.draw(False))
            await broadcast(room)
            await asyncio.sleep(0.18)
        room.dealer_cards.append(room.shoe.draw(True))
        await broadcast(room)
        await asyncio.sleep(0.22)

        room.shoe.reveal(room.dealer_cards[0])
        await broadcast(room)
        await asyncio.sleep(0.3)

        if room.rules.get("insurance") and room.dealer_cards[0]["rank"] == "A":
            elig = [i for i, p in enumerate(room.players) if p["hands"] and p["stack"] >= p["hands"][0]["bet"] // 2]
            if elig:
                room.phase = "insurance"
                room.insurance_idx = elig[0]
                await broadcast(room)
                return

        await after_insurance(room)

    elif action == "insurance" and room.phase == "insurance":
        p = room.players[room.insurance_idx]
        if role == "player" and p["id"] != my_seat:
            return
        if msg.get("buy"):
            cost = p["hands"][0]["bet"] // 2
            if p["stack"] >= cost:
                p["stack"] -= cost
                p["insuranceBet"] = cost
        nxt = room.insurance_idx + 1
        while nxt < len(room.players):
            c = room.players[nxt]
            if c["hands"] and c["stack"] >= c["hands"][0]["bet"] // 2:
                break
            nxt += 1
        if nxt < len(room.players):
            room.insurance_idx = nxt
            await broadcast(room)
        else:
            await after_insurance(room)

    elif action == "player_action" and room.phase == "player_turn":
        p = room.players[room.active_turn["playerIdx"]]
        if role == "player" and p["id"] != my_seat:
            return
        h = p["hands"][room.active_turn["handIdx"]]
        op = msg.get("op")

        if op == "hit":
            h["cards"].append(room.shoe.draw(False))
            ev = eval_hand(h["cards"], h.get("isSplitHand", False))
            if ev["isBust"]:
                h["isScratched"] = True
                h["outcome"] = "lose"
                h["payoutLabel"] = "BUST • SWEPT"
            elif ev["isTwentyOne"]:
                h["isStood"] = True
        elif op == "stand":
            h["isStood"] = True
        elif op == "double":
            if p["stack"] >= h["bet"] and len(h["cards"]) == 2:
                p["stack"] -= h["bet"]
                h["bet"] *= 2
                h["isDoubled"] = True
                h["cards"].append(room.shoe.draw(False))
                ev = eval_hand(h["cards"], h.get("isSplitHand", False))
                if ev["isBust"]:
                    h["isScratched"] = True
                    h["outcome"] = "lose"
                    h["payoutLabel"] = "BUST • SWEPT"
                h["isStood"] = True
        elif op == "split":
            if len(h["cards"]) == 2 and p["stack"] >= h["bet"]:
                p["stack"] -= h["bet"]
                is_aces = h["cards"][0]["rank"] == "A"
                c1, c2 = h["cards"][0], h["cards"][1]
                h1 = {"cards": [c1, room.shoe.draw(False)], "bet": h["bet"], "isSplitHand": True, "isSplitAces": is_aces, "isDoubled": False, "isStood": is_aces, "isSurrendered": False, "isScratched": False, "outcome": None, "payoutLabel": ""}
                h2 = {"cards": [c2, room.shoe.draw(False)], "bet": h["bet"], "isSplitHand": True, "isSplitAces": is_aces, "isDoubled": False, "isStood": is_aces, "isSurrendered": False, "isScratched": False, "outcome": None, "payoutLabel": ""}
                p["hands"][room.active_turn["handIdx"]:room.active_turn["handIdx"] + 1] = [h1, h2]
        elif op == "surrender":
            if len(h["cards"]) == 2 and len(p["hands"]) == 1:
                h["isSurrendered"] = True
                p["stack"] += h["bet"] * 0.5

        all_done = advance_turn(room)
        if all_done:
            room.phase = "dealer_turn"
            await broadcast(room)
            if room.rules.get("dealerMode") == "auto":
                await run_auto_dealer(room)
        else:
            await broadcast(room)

    elif action == "dealer_reveal" and room.phase == "dealer_turn" and role == "dealer":
        if not room.dealer_hole_revealed:
            room.shoe.reveal(room.dealer_cards[1])
            room.dealer_hole_revealed = True
            any_live = any(
                not h["isSurrendered"] and not eval_hand(h["cards"], h.get("isSplitHand", False))["isBust"]
                and not eval_hand(h["cards"], h.get("isSplitHand", False))["isBlackjack"]
                for p in room.players for h in p["hands"]
            )
            if not any_live or not should_dealer_hit(room.dealer_cards, room.rules):
                await broadcast(room)
                await asyncio.sleep(0.45)
                settle_room(room)
            await broadcast(room)

    elif action == "dealer_hit" and room.phase == "dealer_turn" and role == "dealer":
        if room.dealer_hole_revealed and should_dealer_hit(room.dealer_cards, room.rules):
            room.dealer_cards.append(room.shoe.draw(False))
            ev = eval_hand(room.dealer_cards)
            if ev["isBust"] or not should_dealer_hit(room.dealer_cards, room.rules):
                await broadcast(room)
                await asyncio.sleep(0.45)
                settle_room(room)
            await broadcast(room)

    elif action == "next_round" and room.phase == "settlement":
        if role != "dealer" and room.rules.get("dealerMode") == "manual":
            return
        room.dealer_cards = []
        room.dealer_hole_revealed = False
        room.dealer_status = ""
        room.phase = "betting"
        for p in room.players:
            p["hands"] = []
            p["insuranceBet"] = 0
            p["currentBet"] = 0
        if room.shoe.needs_reshuffle():
            room.shoe.shuffle()
        await broadcast(room)

    elif action == "end_table" and role == "dealer" and room.phase in ("betting", "settlement"):
        for p in room.players:
            if p["currentBet"] > 0:
                p["stack"] += p["currentBet"]
                p["currentBet"] = 0
        room.session_active = False
        await broadcast(room)


async def handle_client(reader, writer):
    ctx = {"room": None, "role": None, "seatId": None}
    try:
        req = b""
        while b"\r\n\r\n" not in req:
            chunk = await reader.read(1024)
            if not chunk:
                writer.close()
                return
            req += chunk

        header_text = req.decode("utf-8", errors="ignore")
        lines = header_text.split("\r\n")
        first_line = lines[0] if lines else ""

        headers = {}
        for line in lines[1:]:
            if ":" in line:
                k, v = line.split(":", 1)
                headers[k.strip().lower()] = v.strip()

        if "sec-websocket-key" not in headers:
            body = b'{"status":"ok","service":"royal-felt-ws"}'
            resp = (
                b"HTTP/1.1 200 OK\r\n"
                b"Content-Type: application/json\r\n"
                b"Access-Control-Allow-Origin: *\r\n"
                + f"Content-Length: {len(body)}\r\n\r\n".encode()
                + body
            )
            writer.write(resp)
            await writer.drain()
            writer.close()
            return

        ws_key = headers["sec-websocket-key"]
        accept = base64.b64encode(hashlib.sha1((ws_key + WS_GUID).encode()).digest()).decode()
        handshake = (
            "HTTP/1.1 101 Switching Protocols\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
        ).encode()
        writer.write(handshake)
        await writer.drain()

        while True:
            raw = await ws_recv(reader)
            if raw is None:
                break
            msg = json.loads(raw)
            await handle_message(writer, msg, ctx)
    except Exception:
        pass
    finally:
        room = ctx.get("room")
        if room:
            room.clients.pop(writer, None)
        try:
            writer.close()
        except Exception:
            pass


async def main():
    port = int(os.environ.get("PORT", 8766))
    server = await asyncio.start_server(handle_client, "0.0.0.0", port)
    print(f"Royal Felt WebSocket Room Server listening on port {port}")
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
