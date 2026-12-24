// Must stay first: lets the local preview load @forge/bridge outside Jira.
import './previewBridge';
import React from 'react';
import ReactDOM from 'react-dom';
import { view } from '@forge/bridge';
import App from './App';
import Manager from './Manager';
import FieldTripPanel from './FieldTripPanel';
import RovoBoard, { RovoBoardEdit } from './RovoBoard';

import '@atlaskit/css-reset';

// One Custom UI bundle serves these Jira modules (manifest.yml):
//   field-trip-manager                  the Field Trip page in Apps (Manager)
//   issue-prioritizer-hello-world-page  the JSM queue page (App)
//   field-trip-rovo-board               the "Let Rovo decide" widget (RovoBoard;
//                                       its edit view picks the space)
//   field-trip-live-location            the Field Trip panel on a visit
//                                       (FieldTripPanel: who could take it,
//                                       or the technician's trip location)
const MANAGER_MODULE_KEY = 'field-trip-manager';
const ROVO_BOARD_MODULE_KEY = 'field-trip-rovo-board';

function pageFor(context) {
  if (context?.moduleKey === 'field-trip-live-location') return FieldTripPanel;
  if (context?.moduleKey === MANAGER_MODULE_KEY) return Manager;
  if (context?.moduleKey === ROVO_BOARD_MODULE_KEY) return context?.extension?.entryPoint === 'edit' ? RovoBoardEdit : RovoBoard;
  return App;
}

function render(Page) {
  ReactDOM.render(
    <React.StrictMode>
      <Page />
    </React.StrictMode>,
    document.getElementById('root')
  );
}

// `npm run preview:setup`: the Set up wizard with a fake server, outside
// Jira. Only in the dev server: a production build (what Jira loads) drops
// this branch and the fake server with it.
if (process.env.NODE_ENV === 'development' && process.env.REACT_APP_PREVIEW === 'setup') {
  import('./setupPreview').then(({ default: SetupPreview }) => render(SetupPreview));
} else {
  view
    .getContext()
    .then(async context => {
      if (context?.moduleKey !== 'field-trip-coordinate-lock') return render(pageFor(context));
      // UI modifications run in a background iframe, without a React page.
      const [{ uiModificationsApi }, { installPinLock }] = await Promise.all([
        import('@forge/jira-bridge'), import('./pinFieldLock')
      ]);
      await installPinLock(uiModificationsApi);
    }, () => render(App))
    .catch(() => console.warn('The Site Coordinates editor could not be locked.'));
}
