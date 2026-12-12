import React, { useState } from 'react';

export interface DemoStepAction {
  stepNumber: number;
  title: string;
  caption: string;
  run: () => void;
}

interface DemoScriptBarProps {
  onStepHeartbeat: () => void;
  onStepMonsoon: () => void;
  onStepShortWindow: () => void;
  onStepShowBits: () => void;
  onStepStopHeartbeat: () => void;
  onStepSosLost: () => void;
  onStepSosCancel: () => void;
}

export const DemoScriptBar: React.FC<DemoScriptBarProps> = ({
  onStepHeartbeat,
  onStepMonsoon,
  onStepShortWindow,
  onStepShowBits,
  onStepStopHeartbeat,
  onStepSosLost,
  onStepSosCancel,
}) => {
  const [activeStep, setActiveStep] = useState<number>(0);

  const steps: DemoStepAction[] = [
    {
      stepNumber: 1,
      title: '1. Steady Heartbeat (10)',
      caption: 'Flood gauge sends code 10 (10 B Layer 1 only) through normal windows.',
      run: onStepHeartbeat,
    },
    {
      stepNumber: 2,
      title: '2. Monsoon Rises (11→13)',
      caption: 'Heavy rain drives automatic escalation 10→11→12→13 with flickering windows.',
      run: onStepMonsoon,
    },
    {
      stepNumber: 3,
      title: '3. Shrink Window to 0.4 s',
      caption: 'Only Layer 1 (10 B) lands at ~250 ms; Layer 2 is cut mid-layer & retried next window.',
      run: onStepShortWindow,
    },
    {
      stepNumber: 4,
      title: '4. Inspect Encrypted Bits',
      caption: 'Jump to binary & AES-128-GCM bit inspector showing JSON vs binary savings.',
      run: onStepShowBits,
    },
    {
      stepNumber: 5,
      title: '5. Stop Heartbeat',
      caption: 'Gauge stops transmitting; backend Decision Agent marks it SILENT after timeout.',
      run: onStepStopHeartbeat,
    },
    {
      stepNumber: 6,
      title: '6. SOS Press (User 2041)',
      caption: 'Switch to SOS and send Lost (30) -> Rescuer View gets Layer 1→2→3 progressively.',
      run: onStepSosLost,
    },
    {
      stepNumber: 7,
      title: '7. Cancel SOS (34)',
      caption: 'Press Cancel (34) with replacesEarlier=true -> Receiver closes earlier SOS.',
      run: onStepSosCancel,
    },
  ];

  const handleTrigger = (step: DemoStepAction) => {
    setActiveStep(step.stepNumber);
    step.run();
  };

  return (
    <div className="demo-bar">
      <div className="card-header" style={{ marginBottom: 6 }}>
        <strong style={{ fontSize: '0.92rem' }}>
          3-Minute Guided Judge Demo Script (Click Step in Order or Drive Manually)
        </strong>
        {activeStep > 0 && (
          <span className="pill info">
            Step {activeStep}/7: {steps[activeStep - 1]?.caption}
          </span>
        )}
      </div>
      <div className="flex-wrap">
        {steps.map((s) => (
          <button
            key={s.stepNumber}
            className={`btn btn-sm ${activeStep === s.stepNumber ? 'btn-primary' : ''}`}
            onClick={() => handleTrigger(s)}
          >
            {s.title}
          </button>
        ))}
      </div>
    </div>
  );
};
