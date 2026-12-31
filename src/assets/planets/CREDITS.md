# Planet and moon textures: sources, licenses, processing

Every texture in this directory was made by `scripts/make-planet-textures.py` from the source
listed below. The same table is published on the site at `/credits.html` (linked from the viewer).

**License summary.** USGS and NASA Goddard (Visible Earth, Scientific Visualization Studio) products
are works of the U.S. Government and in the public domain. The Jupiter map (PIA07782) and the
Triton map (PIA18668) are NASA Photojournal images, released for public use under NASA's media
usage guidelines and the JPL image use policy with the credit line given; no Creative Commons or
non-commercial terms apply. The Mimas map (PIA18437) is a NASA Photojournal image under the same
terms. The Sun, Venus, Saturn and Neptune maps are from Solar System Scope and are licensed
**CC BY 4.0** (attribution required, given below and on `/credits.html`). Rotation constants are from NAIF pck00011 (public domain, NASA/JPL).
The Uranus map is made from the Hubble OPAL maps (**CC BY 4.0**: NASA, ESA, A.A. Simon, M.H. Wong; changed as
described below). The maps of Miranda, Ariel, Umbriel, Titania and Oberon are made from NASA/JPL Voyager 2
images, which NASA's media usage guidelines allow to be used with credit (texture maps are named there; NASA
content is generally not subject to copyright in the United States).

**Processing, all bodies.** Decoded as images only (nothing executed), box-filtered down, rolled so
that the left edge is 0 deg and east longitude increases to the right (planetocentric, east-positive,
0-360), never-imaged pixels (value 0) replaced by one flat neutral tone (the mean of the imaged
pixels), resampled to the tiers below and encoded as WebP. No detail was added, painted or
synthesized. Low tier: 512 x 256. High tier: 2048 x 1024 (1024 x 512 for Tethys, Dione, Rhea,
Iapetus, Mimas, Enceladus, Uranus and its moons; the Sun has one 1024 x 512 tier), WebP quality 80
(Tethys/Dione/Iapetus/Mercury 70, Rhea 75, Uranus and its moons 92).

**Processing, Uranian moons** (`scripts/make-uranian-moon-maps.py`). Each image is placed with SPICE
(spacecraft and moon positions, IAU orientation, camera pointing), its aim corrected by matching the lit disc
and then the surface detail of the images already placed; divided by a disc-shading function; leveled, with
shadows softened, near the terminator; and laid over the coarser views, fading out toward the terminator, the
limb and the edge of the frame. Contrast is raised 1.4 times. The mean gray is the moon's geometric albedo
(NASA NSSDC fact sheet). Shadows and lit slopes are those of January 1986. Ground that was never imaged in
light has one flat tone; nothing was painted, mirrored or synthesized.

**Processing, Uranus** (`scripts/make-uranus-map.py`). The measured reflectances in F658N, F547M and
F467M are the red, green and blue of the map, on one scale; brightness is multiplied by F845M (near
infrared) over its mean to the power 0.3, where bands and clouds stand out; small spots in F658N alone
(cosmic ray hits) are removed, and contrast about the mean is then raised 1.6 times, so the bands are
stronger than the eye would see them. The latitudes Hubble could not see go over smoothly to one flat
color.

**Longitude conventions.** The source convention is taken from each product's ISIS label
(`CenterLongitude`, `LongitudeDirection`, `UpperLeftCornerX`): for every map, image columns run
from west to east, so an east-positive map starts at `CenterLongitude + UpperLeftCornerX / R` and a
west-positive one at `-(CenterLongitude - UpperLeftCornerX / R)` deg east. The output always starts
at 0 deg east. The renderer places longitude 0 on the IAU prime meridian (src/app/body-rotation.ts).

| Body | Source (URL) | Author / credit | License | Source convention | Gaps / notes |
|---|---|---|---|---|---|
| Earth | Blue Marble Next Generation w/ topography and bathymetry, April 2004, 5400 x 2700: https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-topography-bathymetry/april/world.topo.bathy.200404.3x5400x2700.jpg (page: https://visibleearth.nasa.gov/images/73776) | NASA Earth Observatory / Reto Stockli, NASA GSFC | Public domain (NASA) | -180 to 180, east-positive, geodetic latitude | none |
| Earth (night lights) | Black Marble 2016, 0.1 deg, 3600 x 1800: https://assets.science.nasa.gov/content/dam/science/esd/eo/images/imagerecords/144000/144898/BlackMarble_2016_01deg.jpg | NASA Earth Observatory / Joshua Stevens, Miguel Roman, NASA GSFC | Public domain (NASA) | -180 to 180, east-positive | one tier, 1024 x 512, shown only on the night side |
| Earth (clouds) | Blue Marble clouds (2002), 2048 x 1024: https://assets.science.nasa.gov/content/dam/science/esd/eo/content-feature/bluemarble/images/cloud_combined_2048.jpg (page: https://visibleearth.nasa.gov/images/57747) | NASA Goddard Space Flight Center / Reto Stockli (Blue Marble 2002, MODIS) | Public domain (NASA) | -180 to 180, east-positive | one bundled tier, 1024 x 512 (q80, `earth-clouds-lo.webp`); gray value used as the cloud layer's opacity |
| Moon | CGI Moon Kit, LROC WAC color mosaic with poles, 4096 x 2048: https://svs.gsfc.nasa.gov/vis/a000000/a004700/a004720/lroc_color_poles_4k.tif (page: https://svs.gsfc.nasa.gov/4720) | NASA Scientific Visualization Studio, Ernie Wright; LRO/LROC (NASA/GSFC/Arizona State University) | Public domain (NASA SVS) | -180 to 180, east-positive (0 deg at center) | none |
| Mercury | MESSENGER MDIS global mosaic 250 m (2013): https://planetarymaps.usgs.gov/mosaic/Mercury_MESSENGER_mosaic_global_250m_2013.tif | USGS Astrogeology; NASA/JHUAPL/Carnegie Institution of Washington | Public domain (USGS) | Equirectangular, CenterLongitude 0, PositiveEast, planetocentric | none (grayscale) |
| Mars | Viking MDIM 2.1 color mosaic 925 m: https://planetarymaps.usgs.gov/mosaic/Mars_Viking_ClrMosaic_global_925m.tif | USGS Astrogeology; NASA Viking | Public domain (USGS) | Simple cylindrical, CenterLongitude 0, PositiveEast, planetocentric | color is the USGS Viking color product |
| Jupiter | Cassini's Best Maps of Jupiter, cylindrical map, PIA07782, 3601 x 1801: https://assets.science.nasa.gov/content/dam/science/psd/photojournal/pia/pia07/pia07782/PIA07782.jpg (page: https://science.nasa.gov/photojournal/cassinis-best-maps-of-jupiter-cylindrical-map/) | NASA/JPL/Space Science Institute | NASA Photojournal, public use with credit | planetocentric latitude, 360 deg of longitude; the longitude origin is not stated by the source, the map is placed with its left edge at 0 deg | Clouds drift relative to System III, so feature longitudes (e.g. the Great Red Spot) are those of December 2000, not of the simulated date; belts and zones are at the right latitudes |
| Io | Galileo SSI / Voyager global color merge 1 km: https://planetarymaps.usgs.gov/mosaic/Io_GalileoSSI-Voyager_Global_Mosaic_ClrMerge_1km.tif | USGS Astrogeology; NASA Galileo, Voyager | Public domain (USGS) | Simple cylindrical, CenterLongitude 0, PositiveWest, planetocentric | none |
| Europa | Voyager / Galileo SSI global mosaic 500 m: https://planetarymaps.usgs.gov/mosaic/Europa_Voyager_GalileoSSI_global_mosaic_500m.tif | USGS Astrogeology; NASA Galileo, Voyager | Public domain (USGS) | Simple cylindrical, CenterLongitude 180, PositiveWest, planetocentric | 4.3% never imaged: neutral fill |
| Ganymede | Voyager / Galileo SSI global color mosaic 1.4 km: https://planetarymaps.usgs.gov/mosaic/Ganymede_Voyager_GalileoSSI_Global_ClrMosaic_1435m.tif | USGS Astrogeology; NASA Galileo, Voyager | Public domain (USGS) | Equirectangular, CenterLongitude 180, PositiveEast, planetocentric | 3.6% neutral fill |
| Callisto | Voyager / Galileo SSI global mosaic 1 km: https://planetarymaps.usgs.gov/mosaic/Callisto_Voyager_GalileoSSI_global_mosaic_1km.tif | USGS Astrogeology; NASA Galileo, Voyager | Public domain (USGS) | Simple cylindrical, CenterLongitude 180, PositiveWest, planetocentric | 3.8% neutral fill |
| Titan | Cassini ISS global mosaic 4 km (P19658): https://planetarymaps.usgs.gov/mosaic/Titan_ISS_P19658_Mosaic_Global_4km.tif | USGS Astrogeology; NASA/JPL/Space Science Institute | Public domain (USGS) | Equirectangular, CenterLongitude 180, PositiveWest, planetocentric | near-infrared surface view through the haze, not Titan's orange visible appearance |
| Tethys | Cassini global mosaic 293 m: https://planetarymaps.usgs.gov/mosaic/Tethys_Cassini_mosaic_global_293m.tif | USGS Astrogeology; NASA/JPL/Space Science Institute | Public domain (USGS) | Equirectangular, CenterLongitude 0, PositiveEast, planetocentric | none |
| Dione | Cassini / Voyager global mosaic 154 m: https://planetarymaps.usgs.gov/mosaic/Dione_Cassini_Voyager_mosaic_global_154m.tif | USGS Astrogeology; NASA Cassini, Voyager | Public domain (USGS) | Equirectangular, CenterLongitude 0, PositiveEast, planetocentric | 0.1% neutral fill |
| Rhea | Cassini / Voyager global mosaic 417 m: https://planetarymaps.usgs.gov/mosaic/Rhea_Cassini_Voyager_mosaic_global_417m.tif | USGS Astrogeology; NASA Cassini, Voyager | Public domain (USGS) | Simple cylindrical, CenterLongitude 180, PositiveWest, planetocentric | none |
| Iapetus | Cassini / Voyager global mosaic 783 m: https://planetarymaps.usgs.gov/mosaic/Iapetus_Cassini_Voyager_mosaic_global_783m.tif | USGS Astrogeology; NASA Cassini, Voyager | Public domain (USGS) | Simple cylindrical, CenterLongitude 0, PositiveWest, planetocentric | none |
| Triton | Voyager 2 global color mosaic 600 m (PIA18668): https://planetarymaps.usgs.gov/mosaic/Triton_Voyager2_ClrMosaic_GlobalFill_600m.tif | Paul Schenk, Lunar and Planetary Institute; NASA/JPL (PIA18668), distributed by USGS | NASA Photojournal / USGS, public use with credit | Equirectangular, CenterLongitude 0, PositiveEast, planetocentric | Voyager 2 saw mainly the southern hemisphere; the source already fills unseen areas with flat tones, and the remaining 38.6% no-data pixels got our neutral fill |
| Pluto | New Horizons LORRI/MVIC global mosaic 300 m (July 2017): https://planetarymaps.usgs.gov/mosaic/Pluto_NewHorizons_Global_Mosaic_300m_Jul2017_8bit.tif | USGS Astrogeology; NASA/JHUAPL/SwRI | Public domain (USGS) | Equirectangular, CenterLongitude 180, PositiveEast, planetographic (= planetocentric on a sphere); north = IAU positive pole | 31.9% (the southern hemisphere in polar night in 2015) neutral fill |
| Charon | New Horizons LORRI/MVIC global mosaic 300 m (July 2017): https://planetarymaps.usgs.gov/mosaic/Charon_NewHorizons_Global_Mosaic_300m_Jul2017_8bit.tif | USGS Astrogeology; NASA/JHUAPL/SwRI | Public domain (USGS) | Simple cylindrical, CenterLongitude 0, PositiveEast, planetographic (sphere) | 33.9% neutral fill |
| Phobos | Viking mosaic 40 px/deg, tied to the DLR control network, 14400 x 7200: https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/Phobos_Viking_Mosaic_40ppd_DLRcontrol.tif | Phil Stooke (University of Western Ontario), Stooke Small Bodies Maps V1.0, MULTI-SA-MULTI-6-STOOKEMAPS-V1.0, NASA Planetary Data System, 2011; after the Viking Orbiter mosaic of Simonelli et al. 1993 (Cornell University); served by USGS Astrogeology | No access or use constraints (the FGDC metadata beside the file); used with credit | Simple cylindrical, CenterLongitude 0, checked against Stickney (49 deg W) | 1024 high tier; drawn on its shape (below) |
| Deimos | Image mosaic of M2 Deimos, 4 px/deg, 1440 x 720: https://sbnarchive.psi.edu/pds4/non_mission/ast-sat.thomas.shape-models_V1_0/data/m2deimosm.fit | Peter Thomas (Cornell University) and others, from Viking Orbiter images; Small Body Optical Shape Models V1.0, NASA Planetary Data System, Small Bodies Node | NASA Planetary Data System archive, public domain (https://pds-geosciences.wustl.edu/faq.html); used with credit | Simple cylindrical, center at longitude 0, east to the right (Swift, 1.8 deg E, is to the right of Voltaire, 3.5 deg W) | high-pass filtered, so it shows relief and no broad differences of tone; 4.2% never imaged, neutral fill; sharp from about 155 deg W to 40 deg E, much coarser elsewhere; 1024 high tier; made with `scripts/make-moon-shapes.py` |
| Mimas | Color Maps of Mimas - 2014, global color mosaic 200 m/px, PIA18437, 6356 x 3178: https://assets.science.nasa.gov/content/dam/science/psd/photojournal/pia/pia18/pia18437/PIA18437.jpg (page: https://science.nasa.gov/photojournal/color-maps-of-mimas-2014/) | NASA/JPL-Caltech/Space Science Institute/Lunar and Planetary Institute (Paul Schenk) | NASA Photojournal, public use with credit | no label; left edge at 0 deg E (360 deg W), east increasing to the right, checked against Herschel crater (about 112 deg W) | 1024 high tier |
| Enceladus | Cassini global mosaic 110 m: https://planetarymaps.usgs.gov/mosaic/Enceladus_Cassini_mosaic_global_110m.tif | USGS Astrogeology; NASA/JPL/Space Science Institute | Public domain (USGS) | Simple cylindrical, CenterLongitude 180, PositiveWest, planetocentric | 1024 high tier; no-data under 0.1% |
| Miranda | Made here from Voyager 2 narrow-angle images of January 1986, geometrically corrected (GEOMED) products C2684409, C2684611, C2684614, C2684617, C2684620, C2684626, C2684629: https://pds-rings.seti.org/holdings/volumes/VGISS_7xxx/ | NASA/JPL (Voyager 2 ISS); images from the PDS Ring-Moon Systems Node; map by `scripts/make-uranian-moon-maps.py` | NASA imagery, free use with credit (https://www.nasa.gov/nasa-brand-center/images-and-media/) | projected to 0-360, east-positive, planetocentric, IAU north up; registration checked against the IAU names of Arden, Elsinore and Inverness Coronae, Verona Rupes, craters Alonso and Stephano (within about 5 deg) | 37% imaged (southern hemisphere, the only one in sunlight in 1986); the rest is one flat tone; 1024 high tier |
| Ariel | Made here from Voyager 2 narrow-angle images of January 1986, geometrically corrected (GEOMED) products C2684338, C2684533, C2684535, C2684537, C2684539; distant: C2681749, C2679746: https://pds-rings.seti.org/holdings/volumes/VGISS_7xxx/ | NASA/JPL (Voyager 2 ISS); images from the PDS Ring-Moon Systems Node; map by `scripts/make-uranian-moon-maps.py` | NASA imagery, free use with credit (https://www.nasa.gov/nasa-brand-center/images-and-media/) | projected to 0-360, east-positive, planetocentric, IAU north up; registration checked against the IAU names of Kachina Chasmata, Korrigan and Sylph Chasmata, crater Melusine (within about 5 deg) | 35% imaged (southern hemisphere, the only one in sunlight in 1986); the rest is one flat tone; 1024 high tier |
| Umbriel | Made here from Voyager 2 narrow-angle images of January 1986, geometrically corrected (GEOMED) products C2682551, C2682545, C2684006, C2684004; distant: C2679722: https://pds-rings.seti.org/holdings/volumes/VGISS_7xxx/ | NASA/JPL (Voyager 2 ISS); images from the PDS Ring-Moon Systems Node; map by `scripts/make-uranian-moon-maps.py` | NASA imagery, free use with credit (https://www.nasa.gov/nasa-brand-center/images-and-media/) | projected to 0-360, east-positive, planetocentric, IAU north up; registration checked against the IAU names of the bright ring in crater Wunda, crater Vuver (within about 5 deg) | 40% imaged (southern hemisphere, the only one in sunlight in 1986); the rest is one flat tone; 1024 high tier |
| Titania | Made here from Voyager 2 narrow-angle images of January 1986, geometrically corrected (GEOMED) products C2683651, C2683649, C2684315, C2684313; more distant: C2683039, C2682524: https://pds-rings.seti.org/holdings/volumes/VGISS_7xxx/ | NASA/JPL (Voyager 2 ISS); images from the PDS Ring-Moon Systems Node; map by `scripts/make-uranian-moon-maps.py` | NASA imagery, free use with credit (https://www.nasa.gov/nasa-brand-center/images-and-media/) | projected to 0-360, east-positive, planetocentric, IAU north up; registration checked against the IAU names of Messina Chasmata, craters Ursula and Gertrude, Rousillon Rupes (within about 5 deg) | 34% imaged (southern hemisphere, the only one in sunlight in 1986); the rest is one flat tone; 1024 high tier |
| Oberon | Made here from Voyager 2 narrow-angle images of January 1986, geometrically corrected (GEOMED) products C2683625, C2683623; distant: C2680904, C2678711: https://pds-rings.seti.org/holdings/volumes/VGISS_7xxx/ | NASA/JPL (Voyager 2 ISS); images from the PDS Ring-Moon Systems Node; map by `scripts/make-uranian-moon-maps.py` | NASA imagery, free use with credit (https://www.nasa.gov/nasa-brand-center/images-and-media/) | projected to 0-360, east-positive, planetocentric, IAU north up; registration checked against the IAU names of craters Hamlet, Othello and Falstaff (within about 5 deg) | 31% imaged (southern hemisphere, the only one in sunlight in 1986); the rest is one flat tone; 1024 high tier |
| Sun | Solar System Scope, 2k_sun.jpg, 2048 x 1024: https://www.solarsystemscope.com/textures/download/2k_sun.jpg (page: https://www.solarsystemscope.com/textures/) | Solar System Scope (INOVE) | CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/) | longitude arbitrary (the photosphere has no fixed features) | partly artistic photosphere texture; one 1024 x 512 tier, put on the Sun's unlit material in place of its flat color once the page is idle |
| Venus | Solar System Scope, 2k_venus_atmosphere.jpg, 2048 x 1024: https://www.solarsystemscope.com/textures/download/2k_venus_atmosphere.jpg | Solar System Scope (INOVE) | CC BY 4.0 | longitude arbitrary (cloud tops, which rotate in about 4 days, not with the surface) | partly artistic cloud-top texture, not the radar surface |
| Saturn | Solar System Scope, 2k_saturn.jpg, 2048 x 1024: https://www.solarsystemscope.com/textures/download/2k_saturn.jpg | Solar System Scope (INOVE), based on NASA/JPL/Space Science Institute Cassini imagery | CC BY 4.0 | longitude arbitrary (banded) | belts and zones only |
| Uranus | Made here from the Hubble OPAL global maps of November 9, 2014 (Cycle 22, second rotation; F658N, F547M, F467M, F845M), 721 x 361: https://archive.stsci.edu/hlsps/opal/cycle22/uranus/ (page: https://archive.stsci.edu/hlsp/opal, DOI https://doi.org/10.17909/T9G593) | NASA, ESA, A.A. Simon, M.H. Wong (OPAL program); changes by `scripts/make-uranus-map.py` | CC BY 4.0 (stated at https://archive.stsci.edu/hlsp/opal and in each file) | 0-360, east-positive (checked with SPICE), planetographic latitude converted to planetocentric, IAU north up | three visible-light filters as red, green and blue, brightness modulated by the near-infrared one, contrast raised 1.6 times; 63% covered, south of about 15 deg S one flat color; the clouds are those of that day; 1024 high tier |
| Neptune | Solar System Scope, 2k_neptune.jpg, 2048 x 1024: https://www.solarsystemscope.com/textures/download/2k_neptune.jpg | Solar System Scope (INOVE) | CC BY 4.0 | longitude arbitrary | partly artistic; storm positions are not those of the simulated date |

The `planetarymaps.usgs.gov/mosaic/...` URLs redirect to the USGS Astrogeology bucket
`https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/...`, which is where the files were
fetched from; each has an ISIS `.lbl` label beside it with the map projection.

## Streamed high-resolution tiers (Earth, Moon)

Larger tiers are not in the repository: `scripts/build-remote-textures.sh` downloads these sources
(SHA-256 pinned), `scripts/make-remote-textures.py` resamples them (area filter), rolls them to 0 deg
east and encodes them as WebP, and the deploy pipeline serves them from `/textures/` with
content-hashed names. The app fetches them only when a body is large on screen (README, "Planet
textures").

| Body | Source (URL) | Author / credit | License | Tiers (WebP quality) |
|---|---|---|---|---|
| Earth | Blue Marble Next Generation w/ topography and bathymetry, April 2004, 21600 x 10800: https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-topography-bathymetry/april/world.topo.bathy.200404.3x21600x10800.jpg (page: https://visibleearth.nasa.gov/images/73776) | NASA Earth Observatory / Reto Stockli, NASA GSFC | Public domain (NASA) | 4096 x 2048 (q80), 8192 x 4096 (q75) |
| Earth (night lights) | Black Marble 2016, 3 km, 13500 x 6750: https://assets.science.nasa.gov/content/dam/science/esd/eo/images/imagerecords/144000/144898/BlackMarble_2016_3km.jpg (page: https://earthobservatory.nasa.gov/features/NightLights) | NASA Earth Observatory / Joshua Stevens, Miguel Roman, NASA GSFC | Public domain (NASA) | 4096 x 2048 (q80) |
| Earth (clouds) | Blue Marble clouds (2002), 2048 x 1024: https://assets.science.nasa.gov/content/dam/science/esd/eo/content-feature/bluemarble/images/cloud_combined_2048.jpg (page: https://visibleearth.nasa.gov/images/57747) | NASA Goddard Space Flight Center / Reto Stockli (Blue Marble 2002, MODIS) | Public domain (NASA) | 2048 x 1024 (q85; the largest the source still offers) |
| Moon | CGI Moon Kit, LROC WAC color mosaic with poles, 8192 x 4096: https://svs.gsfc.nasa.gov/vis/a000000/a004700/a004720/lroc_color_poles_8k.tif (page: https://svs.gsfc.nasa.gov/4720) | NASA Scientific Visualization Studio, Ernie Wright; LRO/LROC (NASA/GSFC/Arizona State University) | Public domain (NASA SVS) | 4096 x 2048 (q80), 8192 x 4096 (q75) |

## Sources considered and not used

- **KSP texture packs (CKAN): Real Solar System's RSS-Textures** (https://github.com/KSP-RO/RSS-Textures)
  are licensed CC BY-NC-SA, and their README says parts derive from Steve Albers' and the Celestia
  Motherlode's maps "used by permission of the licenses for non-commercial release". **RSSVE**
  (https://github.com/KSP-RO/RSSVE) is CC BY-NC-SA 4.0 with cloud textures All Rights Reserved. The
  non-commercial and share-alike terms, and permissions granted only for a non-commercial KSP release,
  do not clearly allow redistribution in this web app, and the files are DXT-compressed derivatives of
  the public-domain maps used here anyway. Not used.
- **Solar System Scope** (https://www.solarsystemscope.com/textures/, CC BY 4.0, up to 8192 x 4096)
  is used only where no public-domain global map exists (Sun, Venus clouds, Saturn, Neptune);
  several of its maps are partly artistic, and the public-domain mission products are preferred
  everywhere else.
- **Ready-made maps of the Uranian moons** (searched December 2026). The JPL Solar System Simulator maps (1440 x
  720) state no license; the Lunar and Planetary Institute mosaics (Paul Schenk) ask users to contact the
  author; USGS Astrogeology lists only control networks and names for them, and of map products an airbrush
  drawing (I-1920, 1988); new mosaics announced at LPSC 2026 (abstract 1331) were not released yet. Hence the
  maps made here.
- **Solar System Scope's Uranus** (CC BY 4.0), used until December 2026: a smooth gradient without features.

## Saturn's rings (schematic, not an image)

Ring and gap boundaries from the NASA NSSDC Saturnian Rings Fact Sheet
(https://nssdc.gsfc.nasa.gov/planetary/factsheet/satringfact.html): C ring 74,658-92,000 km,
B ring 92,000-117,580 km, Cassini Division 117,580-122,170 km, A ring 122,170-136,775 km with the
Encke gap at 133,589 km (325 km wide), F ring at 140,180 km. Each region has one representative
opacity and brightness (src/app/saturn-rings.ts); finer structure is not drawn.

## Rotation constants

src/data/iau-rotation.json, generated by `scripts/gen-iau-rotation.py` from
https://naif.jpl.nasa.gov/pub/naif/generic_kernels/pck/pck00011.tpc (IAU WGCCRE 2015, Archinal et
al. 2018), including the periodic terms the kernel lists.

## Shapes

Phobos and Deimos are drawn with their real shapes (`src/data/moon-shapes.json`, 18 kB, made by `scripts/make-moon-shapes.py`): radii on a grid of
latitude and longitude. Both sources are archived in NASA's Planetary Data System (Small Bodies Node), whose data are in the public domain
(https://pds-geosciences.wustl.edu/faq.html); used with credit.

- Phobos: Gaskell, R.W. (2020), Gaskell Phobos Shape Model V1.0, urn:nasa:pds:gaskell.phobos.shape-model::1.0, https://doi.org/10.26033/xzv5-bw95 (file
  `phobos_quad64q.tab`), from Viking Orbiter 1 and Phobos 2 images. Resampled to 2.5 degrees.
- Deimos: Peter Thomas's numerical shape model of M2 Deimos (Thomas 1993, Icarus 105, 326), from Viking Orbiter images, in Small Body Optical Shape Models V1.0,
  https://sbnarchive.psi.edu/pds4/non_mission/ast-sat.thomas.shape-models_V1_0/ (file `m2deimos.tab`), a grid of 5 degrees. Uncertain by about 400 m from 200 to 355 degrees west.
