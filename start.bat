@echo off
chcp 65001 >nul
cd /d %~dp0

echo ================================
echo   讲透 - 启动中
echo ================================

start "讲透 后端" cmd /k "chcp 65001 >nul && python -m server.main"
timeout /t 2 >nul
start "讲透 前端" cmd /k "chcp 65001 >nul && npm run dev"
timeout /t 4 >nul
start http://localhost:5173

echo 已启动。关闭两个黑窗口即停止服务。
