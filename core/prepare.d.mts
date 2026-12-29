export interface PreparedMemory {
	snapshot: string;
	stat?: {
		mtimeNs: bigint;
		size: number;
	};
}

export declare function prepareMemory(memoryDir: string): PreparedMemory;
