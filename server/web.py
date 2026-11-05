"""联网工具：搜索 + 读网页。

AI 讲题时偶尔需要查东西（课标表述、公式定义、某道题的出处）。
但网络不可靠，所以这里的约定是：**查不到就明说查不到**，绝不让模型瞎编。

安全：只允许 http/https，禁止访问内网地址（防止被利用去打本机服务）。
"""

from __future__ import annotations

import ipaddress
import re
import socket
from typing import Any
from urllib.parse import quote_plus, urlparse

import httpx

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)
HEADERS = {"User-Agent": UA, "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8"}

MAX_CHARS = 2600


def _is_safe_url(url: str) -> tuple[bool, str]:
    try:
        p = urlparse(url)
    except Exception:
        return False, "网址格式不对"
    if p.scheme not in ("http", "https"):
        return False, "只支持 http/https"
    host = p.hostname or ""
    if not host:
        return False, "网址缺少域名"
    try:
        infos = socket.getaddrinfo(host, None)
        for info in infos:
            ip = ipaddress.ip_address(info[4][0])
            if ip.is_private or ip.is_loopback or ip.is_reserved or ip.is_link_local:
                return False, "不允许访问内网地址"
    except socket.gaierror:
        return False, f"域名解析不了：{host}"
    except Exception:
        pass
    return True, ""


def _strip_html(html: str) -> str:
    html = re.sub(r"(?is)<(script|style|noscript|svg)[^>]*>.*?</\1>", " ", html)
    html = re.sub(r"(?is)<br\s*/?>|</p>|</div>|</li>|</h[1-6]>", "\n", html)
    html = re.sub(r"(?s)<[^>]+>", " ", html)
    html = (
        html.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", '"')
        .replace("&#39;", "'")
    )
    html = re.sub(r"[ \t]+", " ", html)
    html = re.sub(r"\n{3,}", "\n\n", html)
    return html.strip()


def fetch_url(url: str) -> dict[str, Any]:
    """读一个网页，返回正文纯文本（截断）。"""
    ok, why = _is_safe_url(url)
    if not ok:
        return {"ok": False, "detail": why}
    try:
        with httpx.Client(
            timeout=15, follow_redirects=True, headers={"User-Agent": UA}
        ) as c:
            r = c.get(url)
        if r.status_code >= 400:
            return {"ok": False, "detail": f"对方返回 {r.status_code}"}
        text = _strip_html(r.text)
        if not text:
            return {"ok": False, "detail": "页面没有可读文字"}
        return {
            "ok": True,
            "url": str(r.url),
            "chars": len(text),
            "text": text[:MAX_CHARS],
            "truncated": len(text) > MAX_CHARS,
        }
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "detail": f"打不开：{e}"}


def _parse_ddg(html: str) -> list[dict[str, str]]:
    out = []
    for m in re.finditer(
        r'<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>(.*?)</a>', html, re.S
    ):
        href, title = m.group(1), _strip_html(m.group(2))
        if title:
            out.append({"title": title, "url": href})
    snippets = [
        _strip_html(m) for m in re.findall(r'class="result__snippet"[^>]*>(.*?)</a>', html, re.S)
    ]
    for i, s in enumerate(snippets):
        if i < len(out):
            out[i]["snippet"] = s[:220]
    return out


def _parse_bing(html: str) -> list[dict[str, str]]:
    out = []
    for m in re.finditer(r'<li class="b_algo".*?</li>', html, re.S):
        block = m.group(0)
        t = re.search(r"<h2[^>]*>\s*<a[^>]+href=\"([^\"]+)\"[^>]*>(.*?)</a>", block, re.S)
        if not t:
            continue
        title = _strip_html(t.group(2))
        if not title:
            continue
        sn = re.search(r'<p[^>]*>(.*?)</p>', block, re.S)
        out.append(
            {
                "title": title,
                "url": t.group(1),
                "snippet": _strip_html(sn.group(1))[:220] if sn else "",
            }
        )
    return out


def _parse_sogou(html: str) -> list[dict[str, str]]:
    out = []
    for m in re.finditer(
        r'<h3[^>]*class="vr-title"[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', html, re.S
    ):
        title = _strip_html(m.group(2))
        if title and len(title) > 1:
            href = m.group(1)
            if href.startswith("/"):
                href = "https://www.sogou.com" + href
            out.append({"title": title, "url": href, "snippet": ""})
        if len(out) >= 8:
            break
    return out


def _parse_sm(html: str) -> list[dict[str, str]]:
    """神马搜索：答案卡片质量不错，先抓卡片，再抓段落片段。"""
    items: list[dict[str, str]] = []
    seen: set[str] = set()

    for m in re.finditer(
        r'<a[^>]+href="([^"]+)"[^>]+class="qk-link-wrapper[^"]*"[^>]*>\s*<div[^>]*>(.*?)</div>',
        html,
        re.S,
    ):
        url = m.group(1)
        txt = _strip_html(m.group(2))
        if len(txt) < 8 or txt in seen:
            continue
        seen.add(txt)
        items.append({"title": txt[:70], "url": url, "snippet": txt[:240]})
        if len(items) >= 6:
            break

    if not items:
        for m in re.finditer(r'<div[^>]+class="qk-paragraph-text"[^>]*>(.*?)</div>', html, re.S):
            txt = _strip_html(m.group(1))
            if len(txt) < 10 or txt in seen:
                continue
            seen.add(txt)
            items.append({"title": txt[:70], "url": "", "snippet": txt[:240]})
            if len(items) >= 6:
                break
    return items


def web_search(query: str, limit: int = 5) -> dict[str, Any]:
    """搜一下。源依次尝试，全都不通就如实说连不上。"""
    q = quote_plus(query)
    attempts = [
        ("神马", "https://m.sm.cn/s", {"q": query}, _parse_sm),
        ("bing", "https://www.bing.com/search", {"q": query}, _parse_bing),
        ("sogou", "https://www.sogou.com/web", {"query": query}, _parse_sogou),
        ("duckduckgo", "https://html.duckduckgo.com/html/", {"q": query}, _parse_ddg),
    ]
    errors = []
    for name, url, params, parser in attempts:
        try:
            with httpx.Client(timeout=12, follow_redirects=True, headers=HEADERS) as c:
                r = c.get(url, params=params)
            if r.status_code >= 400:
                errors.append(f"{name}:{r.status_code}")
                continue
            items = parser(r.text)
            if items:
                return {
                    "ok": True,
                    "source": name,
                    "note": "这些只是线索，不能直接当结论用。要确认就 fetch_url 打开原文看。",
                    "results": items[:limit],
                }
            errors.append(f"{name}:无结果")
        except Exception as e:  # noqa: BLE001
            errors.append(f"{name}:{type(e).__name__}")
    return {
        "ok": False,
        "detail": "搜索源都连不上，别编，直接告诉学生你查不到。",
        "tried": errors,
    }


TOOL_SCHEMA = [
    {
        "type": "function",
        "function": {
            "name": "web_search",
            "description": "联网搜索。需要查课标、定义、题目出处、最新教材表述时用。查不到就如实说查不到。",
            "parameters": {
                "type": "object",
                "properties": {"query": {"type": "string", "description": "搜索词"}},
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "fetch_url",
            "description": "打开一个网页读正文。学生给了链接，或者搜索结果的链接值得细看时用。",
            "parameters": {
                "type": "object",
                "properties": {"url": {"type": "string", "description": "http 或 https 网址"}},
                "required": ["url"],
            },
        },
    },
]
