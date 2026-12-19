from anthropic import Anthropic

client = Anthropic()


def run():
    msg = client.messages.create(
        model="claude-3-5-haiku-latest",
        max_tokens=64,
        messages=[{"role": "user", "content": "hello"}],
    )
    return msg.content
