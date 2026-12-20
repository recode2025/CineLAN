import React, { useState } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { CameraControlPanel } from './components/CameraControlPanel';
import { ConnectModal } from './components/ConnectModal';
import { MultiviewGrid } from './components/MultiviewGrid';
import { PhotoBeautyModal } from './components/PhotoBeautyModal';
import { ProgramPreviewDeck } from './components/ProgramPreviewDeck';
import { TopBar } from './components/TopBar';
import { TooltipProvider } from './components/ui/tooltip';
import { useDirectorEngine } from './hooks/useDirectorEngine';

export default function App() {
  const engine = useDirectorEngine();
  const [connectOpen, setConnectOpen] = useState(false);

  const selectedFeed =
    engine.feeds.find((f) => f.device.id === engine.selectedControlId) ?? engine.feeds[0] ?? null;
  const previewFeed = engine.feeds.find((f) => f.device.id === engine.previewId);
  const programFeed = engine.feeds.find((f) => f.device.id === engine.programId);

  const remoteCount = engine.feeds.filter(
    (f) => !f.isLocalSynthetic && !f.device.id.startsWith('local-')
  ).length;

  return (
    <TooltipProvider delayDuration={250}>
      <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
        <TopBar
          systemInfo={engine.systemInfo}
          recordingMode={engine.recordingMode}
          masterProfile={engine.masterProfile}
          isRecording={engine.isRecording}
          recordingElapsedMs={engine.recordingElapsedMs}
          connectedRemoteCount={remoteCount}
          onChangeMode={engine.setRecordingMode}
          onChangeProfile={engine.setMasterProfileId}
          onSyncAllCameras={() => void engine.syncAllCamerasToProfile()}
          onToggleRecord={() => void engine.toggleRecording()}
          onOpenConnect={() => setConnectOpen(true)}
          onAddWebcam={() => void engine.addLocalWebcam()}
          onAddScreen={() => void engine.addScreenCaptureSource()}
          onOpenRecordings={() => void window.cinelan?.openFolder('recordings')}
        />

        {/* Resizable Studio Workspace */}
        <main className="min-h-0 flex-1 overflow-hidden">
          <Group orientation="horizontal" className="h-full w-full">
            <Panel defaultSize="76%" minSize="52%" className="min-w-0">
              <div className="h-full p-2">
                <Group orientation="vertical" className="h-full w-full">
                  <Panel defaultSize="46%" minSize="28%" className="min-h-0">
                    <ProgramPreviewDeck
                      pvwCanvasRef={engine.pvwCanvasRef}
                      pgmCanvasRef={engine.pgmCanvasRef}
                      previewLabel={previewFeed?.device.name ?? '未选择'}
                      programLabel={programFeed?.device.name ?? '未选择'}
                      recordingMode={engine.recordingMode}
                      masterProfile={engine.masterProfile}
                      composite={engine.composite}
                      isRecording={engine.isRecording}
                      onTriggerSwitch={(transition) => engine.triggerSwitch(transition)}
                      onChangeComposite={(patch) =>
                        engine.setComposite((prev) => ({ ...prev, ...patch }))
                      }
                      onEnableCompositeMode={(preset) => {
                        engine.setRecordingMode('multiview-composite');
                        engine.setComposite((prev) => ({ ...prev, preset }));
                      }}
                    />
                  </Panel>

                  <Separator className="group relative my-1 flex h-1.5 items-center justify-center bg-transparent">
                    <div className="h-0.5 w-8 rounded-full bg-white/10 transition-colors group-hover:bg-white/30 group-data-[separator=active]:bg-signal" />
                  </Separator>

                  <Panel defaultSize="54%" minSize="26%" className="min-h-0">
                    <MultiviewGrid
                      feeds={engine.feeds}
                      programId={engine.programId}
                      previewId={engine.previewId}
                      selectedControlId={engine.selectedControlId}
                      recordingMode={engine.recordingMode}
                      masterProfile={engine.masterProfile}
                      composite={engine.composite}
                      onSelectControl={engine.setSelectedControlId}
                      onSetPreview={(id) => {
                        engine.setPreviewId(id);
                        engine.setSelectedControlId(id);
                      }}
                      onCutToProgram={(id) => engine.triggerSwitch('cut', id)}
                      onCapturePhoto={(id) => void engine.capturePhotoFromDevice(id)}
                      onAssignCompositeSlot={(slotIdx, deviceId) => {
                        engine.setComposite((prev) => {
                          const next = [...prev.slotDeviceIds];
                          while (next.length <= slotIdx) next.push('');
                          next[slotIdx] = deviceId;
                          return { ...prev, slotDeviceIds: next };
                        });
                      }}
                    />
                  </Panel>
                </Group>
              </div>
            </Panel>

            <Separator className="relative w-px bg-line transition-colors hover:bg-white/20 data-[separator=active]:bg-signal" />

            <Panel defaultSize="24%" minSize="290px" maxSize="420px" className="min-w-0">
              <CameraControlPanel
                device={selectedFeed?.device ?? null}
                activeFeed={selectedFeed}
                feeds={engine.feeds}
                programId={engine.programId}
                masterProfile={engine.masterProfile}
                audioChannels={engine.audioChannels}
                masterGain={engine.masterGain}
                onUpdateSettings={engine.updateCameraSettings}
                onUpdateBeauty={engine.updateBeautySettings}
                onCapturePhoto={(id) => void engine.capturePhotoFromDevice(id)}
                onUpdateAudioChannel={engine.updateAudioChannel}
                onChangeMasterGain={engine.setMasterGain}
              />
            </Panel>
          </Group>
        </main>

        {/* Subtle Studio Status Footer */}
        <footer className="flex h-7 shrink-0 items-center justify-between border-t border-line bg-chrome px-3 text-[11px] text-zinc-500">
          <div className="flex items-center gap-2 truncate">
            <span
              className={
                engine.isRecording
                  ? 'h-1.5 w-1.5 shrink-0 rounded-full bg-tally-pgm animate-tally-pulse'
                  : 'h-1.5 w-1.5 shrink-0 rounded-full bg-tally-pvw'
              }
            />
            <span className="truncate text-zinc-400">{engine.statusMessage}</span>
          </div>
          <div className="flex shrink-0 items-center gap-3 pl-3 font-mono text-[10px]">
            <span>
              编码{' '}
              <span className="text-zinc-300">
                {engine.systemInfo?.ffmpeg.preferredH264Encoder ?? '检测中'}
              </span>
            </span>
            <span className="h-3 w-px bg-line-strong" />
            <span>{engine.systemInfo?.beautyTier.tier ?? 'T1'}</span>
          </div>
        </footer>

        {engine.systemInfo && (
          <ConnectModal
            open={connectOpen}
            systemInfo={engine.systemInfo}
            onClose={() => setConnectOpen(false)}
          />
        )}

        {engine.activePhoto && (
          <PhotoBeautyModal
            photo={engine.activePhoto}
            initialBeauty={selectedFeed?.device.beauty}
            onClose={() => engine.setActivePhoto(null)}
            onSaved={(filePath) => {
              engine.setStatusMessage(`精修图片已保存：${filePath}`);
              engine.setActivePhoto(null);
            }}
          />
        )}
      </div>
    </TooltipProvider>
  );
}
