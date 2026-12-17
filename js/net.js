const SERVER_URL_KEY = 'royal_felt_ws_url';

export function getDefaultServerUrl() {
  try {
    const saved = localStorage.getItem(SERVER_URL_KEY);
    if (saved) return saved;
  } catch {
    // ignore
  }
  if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
    return `ws://${location.hostname}:8766`;
  }
  return '';
}

export function saveServerUrl(url) {
  try {
    if (url) localStorage.setItem(SERVER_URL_KEY, url.trim());
  } catch {
    // ignore
  }
}

export class RoomClient {
  constructor({ onJoined, onState, onError, onClose }) {
    this.ws = null;
    this.onJoined = onJoined;
    this.onState = onState;
    this.onError = onError;
    this.onClose = onClose;
    this.role = null;      // 'dealer' | 'player' | 'spectator'
    this.seatId = null;
    this.roomCode = null;
  }

  connect(url) {
    return new Promise((resolve, reject) => {
      try {
        this.ws = new WebSocket(url);
      } catch (err) {
        reject(err);
        return;
      }

      const timer = setTimeout(() => {
        reject(new Error('Connection timed out'));
      }, 6000);

      this.ws.onopen = () => {
        clearTimeout(timer);
        resolve();
      };

      this.ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('Could not connect to room server'));
      };

      this.ws.onclose = () => {
        this.onClose?.();
      };

      this.ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg.type === 'joined') {
            this.role = msg.role;
            this.seatId = msg.seatId;
            this.roomCode = msg.roomCode;
            this.onJoined?.(msg);
          } else if (msg.type === 'room_state') {
            this.onState?.(msg);
          } else if (msg.type === 'error') {
            this.onError?.(msg.message);
          }
        } catch {
          // ignore malformed frames
        }
      };
    });
  }

  send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  disconnect() {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.role = null;
    this.seatId = null;
    this.roomCode = null;
  }
}
