import {mountFbaStep3Panel, chromeSiteTransport} from './panel.mjs';

// The released unpacked extension's manifest key pins this ID across installation paths.
// Never derive trust from URL params, localStorage, page messages or extension discovery.
const teamExtensionId = 'niiipekicfibonfnmabajaaglamlhenk';
const mount = document.getElementById('fba-documents');
mountFbaStep3Panel(mount, {transport: chromeSiteTransport(teamExtensionId)});
mount.replaceChildren(); // clear the light-DOM loading message after successful mount
