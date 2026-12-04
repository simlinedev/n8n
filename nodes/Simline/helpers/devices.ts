/** Shapes `GET /v1/devices` for the node: sender options and one item per SIM. */
import type { IDataObject, INodePropertyOptions } from 'n8n-workflow';

export interface ApiSim {
	readonly id: string;
	readonly deviceId: string;
	readonly slot: number;
	readonly carrier: string;
	readonly label: string | null;
	readonly phoneNumber: string | null;
	readonly isDefaultSender: boolean;
	readonly sendingEnabled: boolean;
	readonly present: boolean;
}

export interface ApiDevice {
	readonly id: string;
	readonly name: string;
	readonly platform?: string;
	readonly presence?: string;
	readonly sims?: readonly ApiSim[];
}

export const AUTO_SENDER: INodePropertyOptions = {
	name: 'Automatic',
	value: 'auto',
	description: 'The least busy online phone, on its default SIM',
};

const simName = (sim: ApiSim): string => {
	const parts = [sim.label, sim.phoneNumber].filter(
		(p): p is string => typeof p === 'string' && p !== '',
	);
	return parts.length > 0 ? parts.join(' · ') : `${sim.carrier} (slot ${sim.slot + 1})`;
};

const simNotes = (sim: ApiSim): string[] => {
	const notes: string[] = [];
	if (sim.isDefaultSender) notes.push('default');
	if (!sim.sendingEnabled) notes.push('sending off');
	if (!sim.present) notes.push('not in phone');
	return notes;
};

/** "Automatic", then each phone (its default SIM), then each of its SIMs. */
export function senderOptions(devices: readonly ApiDevice[]): INodePropertyOptions[] {
	const options: INodePropertyOptions[] = [AUTO_SENDER];
	for (const device of devices) {
		options.push({
			name: `${device.name} (default SIM)`,
			value: device.id,
			description: `Device ${device.id}`,
		});
		for (const sim of device.sims ?? []) {
			const notes = simNotes(sim);
			options.push({
				name: `${device.name}: ${simName(sim)}${notes.length > 0 ? ` (${notes.join(', ')})` : ''}`,
				value: sim.id,
				description: `SIM ${sim.id}, ${sim.carrier}, slot ${sim.slot}`,
			});
		}
	}
	return options;
}

/** One item per SIM with its device's name and presence. */
export function simItems(devices: readonly ApiDevice[]): IDataObject[] {
	return devices.flatMap((device) =>
		(device.sims ?? []).map(
			(sim): IDataObject => ({
				...(sim as unknown as IDataObject),
				deviceName: device.name,
				devicePlatform: device.platform ?? null,
				devicePresence: device.presence ?? null,
			}),
		),
	);
}
