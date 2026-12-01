// SPIKE (throwaway): can a UI Kit (native-render) page read the browser's
// location once? Shows the policy check, then the result of a single read.
import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Button, Code, Heading, Stack, Text } from '@forge/react';

const App = () => {
  const [diag, setDiag] = useState('checking...');
  const [result, setResult] = useState('not run yet');

  useEffect(() => {
    try {
      const hasNavigator = typeof navigator !== 'undefined';
      const policy =
        typeof document !== 'undefined' && (document.permissionsPolicy || document.featurePolicy);
      setDiag(JSON.stringify({
        hasNavigator,
        hasGeolocationApi: hasNavigator && 'geolocation' in navigator,
        policyAllowsGeolocation: policy ? String(policy.allowsFeature('geolocation')) : 'n/a',
        origin: typeof location !== 'undefined' ? location.origin : 'n/a'
      }, null, 2));
    } catch (err) {
      setDiag(`diagnostics failed: ${err.message}`);
    }
  }, []);

  const readOnce = () => {
    try {
      setResult('requesting...');
      const started = Date.now();
      navigator.geolocation.getCurrentPosition(
        (pos) => setResult(
          `SUCCESS ${pos.coords.latitude}, ${pos.coords.longitude} ` +
          `(±${Math.round(pos.coords.accuracy)} m) in ${Date.now() - started} ms`
        ),
        (err) => setResult(`ERROR code ${err.code}: ${err.message} after ${Date.now() - started} ms`),
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
      );
    } catch (err) {
      setResult(`THREW: ${err.message}`);
    }
  };

  return (
    <Stack space="space.200">
      <Heading as="h2">UI Kit location test</Heading>
      <Text>Environment check:</Text>
      <Code>{diag}</Code>
      <Button appearance="primary" onClick={readOnce}>Read my location once</Button>
      <Code>{result}</Code>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
