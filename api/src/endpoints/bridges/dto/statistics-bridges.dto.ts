import {createZodDto} from "nestjs-zod";
import {withDefaultTimeframe, ZRecordStatistics} from "../../../shared/dto/statistics.dto.js";
import {ZBridgeLiveFilters} from "./search-bridges.dto.js";

export const ZStatisticsBridges = ZRecordStatistics.extend({
    ...ZBridgeLiveFilters,
}).transform(withDefaultTimeframe);

export class StatisticsBridgesDto extends createZodDto(ZStatisticsBridges) {}
