/**
 * Built-in zero-install Mobile Camera Companion Web Page served over LAN/Hotspot.
 * Lets any iPhone/Android/Laptop on the same Wi-Fi or Hotspot scan the QR code
 * and immediately join the CineLAN Electron Director Console over low-latency WebRTC
 * (in addition to the full native React Native app).
 */
export function buildMobileWebCameraHtml(params: {
  directorName: string;
  token: string;
}): string {
  const safeName = params.directorName.replace(/[<>&"]/g, '');
  const safeToken = params.token.replace(/[<>&"]/g, '');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <title>CineLAN 机位端 · ${safeName}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: #07090d; color: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, sans-serif; height: 100dvh; overflow: hidden; display: flex; flex-direction: column; }
    #stage { position: relative; flex: 1; background: #000; overflow: hidden; border: 4px solid transparent; transition: border-color 0.15s; }
    #stage.tally-program { border-color: #ef4444; }
    #stage.tally-preview { border-color: #22c55e; }
    video { width: 100%; height: 100%; object-fit: cover; }
    .hud-top { position: absolute; top: 10px; left: 10px; right: 10px; display: flex; justify-content: space-between; align-items: center; gap: 8px; pointer-events: none; }
    .badge { background: rgba(9, 12, 18, 0.78); border: 1px solid rgba(255,255,255,0.16); padding: 5px 10px; border-radius: 6px; font-size: 12px; font-family: ui-monospace, monospace; }
    .badge.pgm { background: #dc2626; border-color: #fca5a5; font-weight: 700; }
    .badge.pvw { background: #16a34a; border-color: #86efac; font-weight: 700; }
    .controls { background: #0f131c; border-top: 1px solid #1e293b; padding: 12px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }
    input, select, button { background: #1a2234; color: #f8fafc; border: 1px solid #334155; border-radius: 8px; padding: 8px 12px; font-size: 13px; }
    button.primary { background: #e11d48; border-color: #fb7185; font-weight: 700; }
    button.connected { background: #15803d; border-color: #4ade80; }
    #status { font-size: 12px; color: #94a3b8; width: 100%; font-family: ui-monospace, monospace; }
  </style>
</head>
<body>
  <div id="stage">
    <video id="preview" autoplay playsinline muted></video>
    <div class="hud-top">
      <div class="badge" id="tallyBadge">STANDBY</div>
      <div class="badge" id="statsBadge">RTT -- ms · 1080p</div>
    </div>
  </div>
  <div class="controls">
    <input id="camName" value="Phone Cam" style="width: 120px" placeholder="机位名称" />
    <select id="facing">
      <option value="environment">后置主摄</option>
      <option value="user">前置镜头</option>
    </select>
    <button id="btnConnect" class="primary">连接导播台</button>
    <button id="btnPhoto">拍照回传</button>
    <div id="status">等待启动摄像头并连接 ${safeName}…</div>
  </div>
  <script>
    const TOKEN = "${safeToken}";
    const stage = document.getElementById('stage');
    const video = document.getElementById('preview');
    const tallyBadge = document.getElementById('tallyBadge');
    const statsBadge = document.getElementById('statsBadge');
    const statusEl = document.getElementById('status');
    const btnConnect = document.getElementById('btnConnect');
    const btnPhoto = document.getElementById('btnPhoto');
    const facingEl = document.getElementById('facing');
    const camNameEl = document.getElementById('camName');

    const deviceId = 'webcam-' + Math.random().toString(36).slice(2, 8);
    let localStream = null;
    let ws = null;
    let pc = null;
    let directorId = 'director-desktop';
    let rttMs = 0;

    async function startCamera() {
      if (localStream) localStream.getTracks().forEach(t => t.stop());
      localStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: facingEl.value,
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30 }
        },
        audio: true
      });
      video.srcObject = localStream;
    }

    function send(msg) {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    }

    async function createPeer() {
      if (pc) pc.close();
      pc = new RTCPeerConnection({ iceServers: [] });
      localStream.getTracks().forEach(t => pc.addTrack(t, localStream));
      pc.onicecandidate = (e) => {
        if (e.candidate) {
          send({ type: 'webrtc:ice', fromId: deviceId, toId: directorId, candidate: e.candidate.toJSON() });
        }
      };
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      send({ type: 'webrtc:offer', fromId: deviceId, toId: directorId, sdp: offer.sdp });
    }

    function capturePhoto(requestId) {
      if (!video.videoWidth) return;
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext('2d').drawImage(video, 0, 0);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
      const base64Data = dataUrl.split(',')[1] || '';
      send({
        type: 'camera:photo-result',
        requestId: requestId || ('manual-' + Date.now()),
        deviceId,
        width: canvas.width,
        height: canvas.height,
        mimeType: 'image/jpeg',
        base64Data,
        timestampMs: Date.now()
      });
      statusEl.textContent = '已抓取高清照片并回传导播台 (' + canvas.width + 'x' + canvas.height + ')';
    }

    btnPhoto.onclick = () => capturePhoto('manual-' + Date.now());
    facingEl.onchange = async () => {
      if (!localStream) return;
      await startCamera();
      if (pc) await createPeer();
    };

    btnConnect.onclick = async () => {
      try {
        statusEl.textContent = '正在请求摄像头权限…';
        await startCamera();
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = new WebSocket(proto + '//' + location.host + '/ws');
        ws.onopen = () => {
          btnConnect.textContent = '已连接';
          btnConnect.classList.add('connected');
          statusEl.textContent = '已接入局域网导播台，正在建立低延迟 WebRTC 视频通道…';
          send({
            type: 'hello',
            deviceId,
            name: camNameEl.value || 'Mobile WebCam',
            model: navigator.userAgent.includes('iPhone') ? 'iPhone Web' : (navigator.userAgent.includes('Android') ? 'Android Web' : 'Web Camera'),
            platform: navigator.userAgent.includes('iPhone') ? 'ios' : (navigator.userAgent.includes('Android') ? 'android' : 'web'),
            role: 'camera',
            sourceKind: 'camera',
            token: TOKEN
          });
          setInterval(() => {
            send({ type: 'clock:ping', seq: Date.now(), clientSendMs: Date.now() });
          }, 2500);
        };
        ws.onmessage = async (ev) => {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'welcome') {
            directorId = msg.directorId;
            await createPeer();
          } else if (msg.type === 'webrtc:answer' && pc) {
            await pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
            statusEl.textContent = '低延迟推流中 · ' + video.videoWidth + 'x' + video.videoHeight;
          } else if (msg.type === 'webrtc:ice' && pc) {
            await pc.addIceCandidate(msg.candidate);
          } else if (msg.type === 'director:tally' && msg.deviceId === deviceId) {
            stage.className = msg.tally === 'program' ? 'tally-program' : (msg.tally === 'preview' ? 'tally-preview' : '');
            tallyBadge.className = 'badge ' + (msg.tally === 'program' ? 'pgm' : (msg.tally === 'preview' ? 'pvw' : ''));
            tallyBadge.textContent = msg.tally === 'program' ? 'ON AIR · PGM' : (msg.tally === 'preview' ? 'PREVIEW · PVW' : 'STANDBY');
          } else if (msg.type === 'camera:capture-photo' && msg.deviceId === deviceId) {
            capturePhoto(msg.requestId);
          } else if (msg.type === 'clock:pong') {
            rttMs = Math.max(0, Date.now() - msg.clientSendMs);
            statsBadge.textContent = 'RTT ' + rttMs + ' ms · ' + (video.videoWidth || 1920) + 'x' + (video.videoHeight || 1080);
            send({ type: 'device:telemetry', deviceId, telemetry: { rttMs, fpsActual: 30 } });
          } else if (msg.type === 'camera:set-settings' && msg.deviceId === deviceId && localStream) {
            const track = localStream.getVideoTracks()[0];
            if (track && track.applyConstraints && typeof msg.patch.zoom === 'number') {
              try { await track.applyConstraints({ advanced: [{ zoom: msg.patch.zoom }] }); } catch {}
            }
          }
        };
        ws.onclose = () => {
          btnConnect.textContent = '重新连接';
          btnConnect.classList.remove('connected');
          statusEl.textContent = '连接已断开';
        };
      } catch (err) {
        statusEl.textContent = '启动失败：' + (err.message || err) + '（请通过 HTTPS :9877 链接打开，并先信任 /ca.crt 本机根证书，或直接使用 CineLAN 原生 App）';
      }
    };
  </script>
</body>
</html>`;
}
