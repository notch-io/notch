#!/data/data/com.termux/files/usr/bin/sh
termux-wake-lock
nohup "$HOME/.local/bin/notch" serve --host 127.0.0.1 --port 5679 >> "$HOME/.notch/daemon.out" 2>&1 &
