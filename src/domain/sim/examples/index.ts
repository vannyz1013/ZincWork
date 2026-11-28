/** Representative simulator outputs, bundled for "Load example" and for tests. */
import ngspiceTT from './ngspice_ota_tt.log?raw';
import ltspicePVT from './ltspice_ota_pvt.log?raw';
import pvtSweep from './ota_pvt_sweep.csv?raw';
import matrix from './ota_corners_matrix.csv?raw';
import bandgapLong from './bandgap_runs_long.csv?raw';

export interface ExampleSource {
  name: string;
  text: string;
  description: string;
}

export const SIM_EXAMPLES: ExampleSource[] = [
  { name: 'ngspice_ota_tt.log', text: ngspiceTT, description: 'ngspice batch log, nominal corner: AC + transient .meas, one failed measurement' },
  { name: 'ltspice_ota_pvt.log', text: ltspicePVT, description: 'LTspice log with .step temp × vdd (6 corners), stepped measurement tables' },
  { name: 'ota_pvt_sweep.csv', text: pvtSweep, description: 'CSV, one row per corner, units in headers, one failed value' },
  { name: 'ota_corners_matrix.csv', text: matrix, description: 'CSV, one row per measurement and one column per corner (spreadsheet export)' },
  { name: 'bandgap_runs_long.csv', text: bandgapLong, description: 'CSV, one row per measurement with unit and run columns (bandgap)' },
];
