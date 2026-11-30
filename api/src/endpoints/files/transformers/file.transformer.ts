import {TFile} from "../../../database/schemas/index.js";
import {OpensearchTransformerResult} from "../../../services/opensearch/utils.js";

export function FileTransformer(record: TFile): OpensearchTransformerResult {
    return {
        unique: {
            id: record.id,
            organization_id: record.organization_id,
            created_by_id: record.created_by_id,
            updated_by_id: record.updated_by_id,
            owner_id: record.owner_id,
            created_at: record.created_at,
            updated_at: record.updated_at,

            bridge_id: record.bridge_id,
            sha256: record.sha256,
            inode: record.inode,
        },
        translation: {
            name: record.name,
            description: record.description,
        },
    };
}
