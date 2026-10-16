# Tor per il worker (arricchimento .onion): proxy SOCKS raggiungibile solo da linko-net
FROM alpine:3.20
RUN apk add --no-cache tor
COPY torrc /etc/tor/torrc
USER tor
CMD ["tor", "-f", "/etc/tor/torrc"]
