import { registerRoot, Composition } from 'remotion';
import { TantawyGroupVideo } from './TantawyGroupVideo';

// Use Composition with registerRoot to properly define the video composition
registerRoot(() => (
  <Composition
    id="TantawyGroupVideo"
    component={TantawyGroupVideo}
    durationInFrames={600}
    fps={30}
    width={1280}
    height={720}
  />
));
