# Changelog

## 0.1.0 (unreleased)

- **Simline** node: Message (Send, Get, Get Many), Device (Get Many, per device or per SIM), Conversation (Get Many, Get, Mark as Read). Send takes a sender (automatic, phone, SIM or SIM number, plus SIM slot), channel (SMS, iMessage, SMS then iMessage) and an idempotency key. Usable as an AI Agent tool.
- **Simline Trigger** node: `message.received`, `message.sent`, `message.delivered`, `message.failed`, `device.online`, `device.offline`. Registers a Simline webhook on activation, verifies every `Simline-Signature`, removes the webhook on deactivation.
- **Simline API** credential: API key (Bearer) and base URL, tested by reading one conversation.
