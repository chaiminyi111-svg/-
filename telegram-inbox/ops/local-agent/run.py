#!/usr/bin/env python3
"""本机 agent：在服务器上直接改代码、跑测试，把总结打到 stdout。

模型配置读 /opt/-/agent/agent.env（LLM_MODEL / LLM_API_KEY / LLM_BASE_URL）。
--check 只做一次模型连通性和工具调用自检，不启动 agent。
"""

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

ENV_FILE = Path(os.environ.get("AGENT_ENV_FILE", "/opt/-/agent/agent.env"))
RUNS_DIR = Path(os.environ.get("AGENT_RUNS_DIR", "/opt/-/agent/runs"))
WORKSPACE = os.environ.get("AGENT_WORKSPACE", "/opt/-/agent/app/telegram-inbox")
TARGET_BRANCH = os.environ.get("AGENT_TARGET_BRANCH", "feat/snapchat-channel")

PROJECT_CONTEXT = """你在 ailis 客服台的代码仓库里干活。

环境事实：
- 代码在 {workspace}，是 git 仓库（有一个 baseline 提交），没有远端，不要 git push。
- 技术栈：Node 24 + Express + node:sqlite（DatabaseSync），前端是原生 JS（public/app.js）。
- 测试命令：npm test（node --test）。改完必须跑相关测试，全绿才算完成。
- AGENTS.md 里有项目结构和历史决策，动手前先读相关章节。
- data/、.env、node_modules 你读不到也不需要动；数据库在 /opt/-/telegram-inbox/data/inbox.db，属于生产数据，只读都不碰。
- 不要重启或部署生产服务（那是 /deploy 的活），你只负责把代码改对、测通。

工作方式：
- 先看清楚再改，改动尽量小，别顺手重构无关代码。
- 中文注释，风格跟现有代码保持一致。
- 动手前先开分支：git checkout -B agent/<简短英文描述>。不要直接推 feat/snapchat-channel 或 main。
- 测试通过后提交（中文提交信息）并推送：git push -u origin HEAD。
- 推送成功后，仓库里的 agent-pr 工作流会自动开 PR。总结里给两条链接：
  PR 列表 https://github.com/chaiminyi111-svg/-/pulls?q=head:<分支名>
  一键开 PR https://github.com/chaiminyi111-svg/-/compare/feat/snapchat-channel...<分支名>?expand=1
- 推送失败（权限/网络）不要丢改动：留在工作区，并在总结里说明推送失败的原因。
- 完成后用中文给一段总结：改了哪些文件、为什么这么改、测试跑没跑过、分支名、要不要部署。
"""


def load_env(path: Path) -> dict:
    data = {}
    try:
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            data[key.strip()] = value.strip().strip('"').strip("'")
    except FileNotFoundError:
        pass
    return data


def resolve_config() -> dict:
    merged = {**load_env(ENV_FILE), **{k: v for k, v in os.environ.items() if k.startswith("LLM_")}}
    return {
        "model": merged.get("LLM_MODEL", "").strip(),
        "api_key": merged.get("LLM_API_KEY", "").strip(),
        "base_url": merged.get("LLM_BASE_URL", "").strip() or None,
    }


def check(config: dict) -> int:
    from litellm import completion

    tools = [{
        "type": "function",
        "function": {
            "name": "run_shell",
            "description": "执行一条 shell 命令",
            "parameters": {
                "type": "object",
                "properties": {"cmd": {"type": "string"}},
                "required": ["cmd"],
            },
        },
    }]
    started = time.time()
    try:
        response = completion(
            model=config["model"],
            api_key=config["api_key"] or None,
            base_url=config["base_url"],
            messages=[{"role": "user", "content": "请调用 run_shell 工具执行 ls"}],
            tools=tools,
            timeout=90,
        )
    except Exception as error:  # noqa: BLE001 - 自检要原样报错
        print(f"模型调用失败：{type(error).__name__}: {error}")
        return 2

    message = response.choices[0].message
    calls = [call.function.name for call in (getattr(message, "tool_calls", None) or [])]
    print(f"模型：{config['model']}  base_url：{config['base_url'] or '默认'}  耗时：{time.time() - started:.1f}s")
    print(f"回复：{(message.content or '')[:200]}")
    print(f"tool_calls：{calls or '无'}")
    if not calls:
        print("⚠️ 模型没返回工具调用，agent 循环大概率跑不起来（多半是不支持 function calling）")
        return 3
    print("✅ 模型支持工具调用，可以跑 agent")
    return 0


def summarize(conversation) -> tuple[str, int]:
    events = getattr(getattr(conversation, "state", None), "events", None) or []
    texts, tool_calls = [], 0
    for event in events:
        if getattr(event, "tool_name", None):
            tool_calls += 1
        message = getattr(event, "llm_message", None)
        if getattr(message, "role", None) != "assistant":
            continue
        for part in getattr(message, "content", None) or []:
            text = getattr(part, "text", None)
            if text:
                texts.append(text)
    return (texts[-1] if texts else ""), tool_calls


def dry_run(config: dict, workspace: str) -> int:
    """只构造 agent，不发模型请求，用来验证 SDK 接口和工具装载。"""
    from openhands.sdk import LLM, Agent, Conversation, Tool
    from openhands.tools.file_editor import FileEditorTool
    from openhands.tools.task_tracker import TaskTrackerTool
    from openhands.tools.terminal import TerminalTool

    llm = LLM(model=config["model"], api_key=config["api_key"] or None, base_url=config["base_url"])
    agent = Agent(
        llm=llm,
        tools=[
            Tool(name=TerminalTool.name),
            Tool(name=FileEditorTool.name),
            Tool(name=TaskTrackerTool.name),
        ],
    )
    conversation = Conversation(agent=agent, workspace=workspace)
    print(f"模型：{config['model']}")
    print(f"工作区：{workspace}")
    print(f"工具：{[tool.name for tool in agent.tools]}")
    print(f"会话对象：{type(conversation).__name__}")
    print("✅ SDK 装载正常（没有调用模型）")
    return 0


def event_tail(conversation, limit: int = 8) -> list:
    events = getattr(getattr(conversation, "state", None), "events", None) or []
    tail = []
    for event in events[-limit:]:
        message = getattr(event, "llm_message", None)
        tail.append({
            "type": type(event).__name__,
            "source": getattr(event, "source", None),
            "role": getattr(message, "role", None) if message else None,
            "tool": getattr(event, "tool_name", None),
            "text": str(getattr(message, "content", ""))[:300] if message else None,
        })
    return tail


def _git(workspace: str, *args: str) -> str:
    result = subprocess.run(
        ["git", "-C", workspace, *args], capture_output=True, text=True, timeout=60
    )
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or f"git {' '.join(args)} 失败")
    return result.stdout.strip()


def workspace_status(workspace: str, apply: bool = False) -> dict:
    """给 /deploy 用：确认要上线的就是远端合并后的代码。"""
    fetch_error = ""
    try:
        _git(workspace, "fetch", "-q", "origin", TARGET_BRANCH)
    except Exception as exc:  # noqa: BLE001 - 网络问题要报出来，但不能让部署检查崩掉
        fetch_error = str(exc)

    def snapshot() -> dict:
        branch = _git(workspace, "rev-parse", "--abbrev-ref", "HEAD")
        head = _git(workspace, "rev-parse", "HEAD")
        remote = _git(workspace, "rev-parse", f"origin/{TARGET_BRANCH}")
        dirty = len([line for line in _git(workspace, "status", "--porcelain").splitlines() if line.strip()])
        ahead = int(_git(workspace, "rev-list", "--count", f"origin/{TARGET_BRANCH}..HEAD") or 0)
        behind = int(_git(workspace, "rev-list", "--count", f"HEAD..origin/{TARGET_BRANCH}") or 0)
        same_tree = (
            subprocess.run(
                ["git", "-C", workspace, "diff", "--quiet", "HEAD", f"origin/{TARGET_BRANCH}"],
                timeout=60,
            ).returncode
            == 0
        )
        return {
            "branch": branch,
            "head": head,
            "remote": remote,
            "dirty": dirty,
            "ahead": ahead,
            "behind": behind,
            "sameTree": same_tree,
            "target": TARGET_BRANCH,
            "fetchError": fetch_error,
        }

    state = snapshot()
    # 快进之后必须重算，否则报出去的是快进前的旧状态
    if apply and state["dirty"] == 0 and not state["sameTree"]:
        _git(workspace, "checkout", "-q", "-B", TARGET_BRANCH, f"origin/{TARGET_BRANCH}")
        state = snapshot()
    return state


def branch_links(workspace: str) -> str:
    """agent 分支推送后附上一键开 PR 的链接，不依赖模型记得写。"""
    try:
        branch = subprocess.run(
            ["git", "-C", workspace, "rev-parse", "--abbrev-ref", "HEAD"],
            capture_output=True, text=True, timeout=10,
        ).stdout.strip()
    except Exception:  # noqa: BLE001 - 拿不到分支就算了
        return ""
    if not branch.startswith("agent/"):
        return ""
    return (
        f"\n\n分支：{branch}\n"
        f"PR 列表：https://github.com/chaiminyi111-svg/-/pulls?q=head:{branch}\n"
        f"一键开 PR：https://github.com/chaiminyi111-svg/-/compare/feat/snapchat-channel...{branch}?expand=1"
    )


def run_agent(config: dict, task: str, workspace: str) -> int:
    from openhands.sdk import LLM, Agent, Conversation, Tool
    from openhands.tools.file_editor import FileEditorTool
    from openhands.tools.task_tracker import TaskTrackerTool
    from openhands.tools.terminal import TerminalTool

    prompt = f"{PROJECT_CONTEXT.format(workspace=workspace)}\n\n任务：\n{task}"

    llm = LLM(model=config["model"], api_key=config["api_key"] or None, base_url=config["base_url"])
    agent = Agent(
        llm=llm,
        tools=[
            Tool(name=TerminalTool.name),
            Tool(name=FileEditorTool.name),
            Tool(name=TaskTrackerTool.name),
        ],
    )
    conversation = Conversation(agent=agent, workspace=workspace)
    started = time.time()
    conversation.send_message(prompt)
    failure = None
    try:
        conversation.run()
    except Exception as error:  # noqa: BLE001 - 要把失败原因报回去
        failure = f"{type(error).__name__}: {error}"

    summary, tool_calls = summarize(conversation)
    elapsed = time.time() - started

    RUNS_DIR.mkdir(parents=True, exist_ok=True)
    log_path = RUNS_DIR / f"{time.strftime('%Y%m%d-%H%M%S')}.json"
    metrics = getattr(getattr(conversation, "state", None), "stats", None)
    try:
        log_path.write_text(json.dumps({
            "task": task,
            "summary": summary,
            "tool_calls": tool_calls,
            "seconds": round(elapsed, 1),
            "model": config["model"],
            "metrics": str(metrics)[:4000],
            "failure": failure,
            "tail": event_tail(conversation),
        }, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:  # noqa: BLE001 - 日志写不进去不影响主流程
        pass

    # 桥接只把标记之后的内容发给 Telegram，前面是 SDK 的调试输出
    if failure and not summary:
        print("===SUMMARY===")
        print(f"跑出错了：{failure}\n\n—— {tool_calls} 次工具调用 · {elapsed / 60:.1f} 分钟 · 日志 {log_path.name}")
        return 1
    summary = f"{summary}{branch_links(workspace)}"
    print("===SUMMARY===")
    print(f"{summary or '(模型没给总结，去看日志)'}\n\n—— {tool_calls} 次工具调用 · {elapsed / 60:.1f} 分钟 · 日志 {log_path.name}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--task")
    parser.add_argument("--task-file")
    parser.add_argument("--workspace", default=WORKSPACE)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--status", action="store_true")
    parser.add_argument("--sync", action="store_true", help="打印工作区 git 状态（JSON）")
    parser.add_argument("--apply", action="store_true", help="配合 --sync：把工作区切到远端分支")
    args = parser.parse_args()

    # SDK 的 pydantic settings 会读当前目录下的 .env，切到干净目录再导入
    os.chdir(os.environ.get("AGENT_CWD", "/opt/-/agent"))

    config = resolve_config()
    if args.status:
        print("configured" if config["model"] else "unconfigured")
        return 0
    if args.sync:
        print(json.dumps(workspace_status(args.workspace, apply=args.apply), ensure_ascii=False))
        return 0
    if not config["model"]:
        print(f"没配 LLM_MODEL，先写 {ENV_FILE}")
        return 1
    if args.check:
        return check(config)
    if args.dry_run:
        return dry_run(config, args.workspace)

    if args.task_file:
        task = Path(args.task_file).read_text(encoding="utf-8")
    elif args.task:
        task = args.task
    else:
        task = sys.stdin.read()
    if not task.strip():
        print("任务是空的")
        return 1

    return run_agent(config, task.strip(), args.workspace)


if __name__ == "__main__":
    sys.exit(main())
